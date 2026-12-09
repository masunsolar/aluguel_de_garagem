import "server-only";
import { randomBytes } from "node:crypto";
import { iso, json, q, sql, tx, type Query } from "../db";
import { hashCode } from "../auth";
import { ConflictError, ForbiddenError, UserError } from "../errors";
import { identifies } from "./credit";
import { sameOwner, type Who } from "../identity";
import { addDays, packageState, trimWindow, packageWindow, type PackageKind, type PackagePlan } from "../packages";
import { getAdvanceDays, getPackagePlans, getPix, getPricing } from "../settings";
import { pixPayload } from "../pix";
import { brl } from "../pricing";
import { brtDay, fmtBR } from "../time";
import { RULES } from "../rules";

/**
 * PACOTES DE USOS: a pessoa compra N usos (pernoites ou diárias) e dá check-in nos dias em que usa a vaga.
 *
 * - Venda (`use_packages`): foto do plano + preço COBRADO (imutável, trigger). Só vale usar se o admin marcou como pago,
 *   o pacote está ativo, dentro da validade e com saldo. Validade vencida e saldo zerado são calculados na leitura.
 * - Razão de usos (`use_package_uses`): check-in = −1, check-in cancelado = +1, ajuste do admin = ±N com motivo.
 *   O banco recusa saldo negativo/acima do total e devolver o mesmo check-in duas vezes (trigger).
 * - Check-in = RESERVA normal de R$ 0, já paga, ligada ao pacote: calendário, conflitos (exclusion constraint),
 *   bloqueios e status continuam valendo. 1 por dia por pacote (índice único). Nunca gera crédito em dinheiro.
 * - Toda operação que mexe no saldo roda numa transação com o MESMO advisory lock: dois check-ins ao mesmo tempo no
 *   último uso não gastam o mesmo uso (o segundo vê o primeiro e é recusado).
 * - Auditoria: cada mudança grava o evento no MESMO comando SQL (CTE), com `package_id` em reservation_events.
 */

const LOCK = q`select pg_advisory_xact_lock(727275)`; // um lock só para os pacotes (o do crédito é 727274)
const OCCUPY = ["pendente", "confirmada", "em_andamento", "bloqueada", "irregular"];
type Actor = "admin" | "vizinho";
const uuids = (l: string[]) => l.filter((i) => /^[0-9a-f-]{36}$/i.test(i)).join(",");

// ----- Leitura -----
type Row = Record<string, any>;
const toPackage = (p: Row, today = brtDay(new Date())) => {
  const remaining = p.total_eff - p.used;
  const base = { id: p.id as string, planId: p.plan_id as string, planName: p.plan_name as string, kind: p.plan_kind as PackageKind,
    usesTotal: p.total_eff as number, usesUsed: p.used as number, remaining, priceCents: p.price_cents as number,
    validUntil: String(p.valid_until).slice(0, 10), paymentStatus: p.payment_status as "pendente" | "pago", paidAt: iso(p.paid_at),
    status: p.status as "ativo" | "cancelado", receiptCount: Number(p.receipt_count ?? 0), createdAt: iso(p.created_at)! };
  return { ...base, state: packageState(base, today) };
};
/** Saldo calculado na leitura: total = usos do plano + ajustes; usados = check-ins não devolvidos. `ids` vazio = todos. */
async function packageRows(ids: string | null): Promise<Row[]> {
  if (ids === "") return [];
  // valid_until::text: o driver `pg` converteria `date` para Date no fuso do servidor
  return sql`select p.*, p.valid_until::text as valid_until,
      (p.uses_total + coalesce((select sum(u.amount) from use_package_uses u where u.package_id = p.id and u.kind = 'ajuste'), 0))::int as total_eff,
      (-coalesce((select sum(u.amount) from use_package_uses u where u.package_id = p.id and u.kind <> 'ajuste'), 0))::int as used,
      (select count(*)::int from use_package_receipts c where c.package_id = p.id) as receipt_count
    from use_packages p where ${ids}::text is null or p.id::text = any(string_to_array(${ids}::text, ',')) order by p.created_at desc`;
}
async function checkinsOf(ids: string[]) {
  if (!ids.length) return [];
  const rows = await sql`select id, package_id, package_day::text as day, start_at, end_at, status, source, created_at from reservations
    where package_id::text = any(string_to_array(${ids.join(",")}, ',')) and deleted_at is null order by package_day desc, created_at desc`;
  return rows.map((r) => ({ id: r.id as string, packageId: r.package_id as string, day: r.day as string, start: iso(r.start_at)!, end: iso(r.end_at)!,
    status: r.status as string, source: r.source as string }));
}

/** "Meu pacote": só os pacotes deste aparelho (cookie assinado). Nada de apto, placa, telefone nem dados de outras pessoas. */
export async function listMinePackages(ids: string[]) {
  const rows = await packageRows(uuids(ids));
  const ck = await checkinsOf(rows.map((r) => r.id));
  const now = Date.now();
  return rows.map((r) => ({ ...toPackage(r), firstName: String(r.name ?? "").trim().split(/\s+/)[0] ?? "",
    checkins: ck.filter((c) => c.packageId === r.id).map(({ packageId, source, ...c }) => ({ ...c,
      canCancel: c.status !== "cancelada" && +new Date(c.start) > now })) }));
}
export async function findPackageByCode(code: string) {
  const [r] = await sql`select id from use_packages where access_hash = ${hashCode(code)}`;
  return (r?.id as string | undefined) ?? null;
}

/** Painel do admin: planos, vendas (com saldo, check-ins, comprovantes e histórico) e o aviso de PIX incompleto. */
export async function packagesOverview() {
  const rows = await packageRows(null);
  const ids = rows.map((r) => r.id as string);
  const ck = await checkinsOf(ids);
  const rec = ids.length ? await sql`select id, package_id, actor, mime, created_at from use_package_receipts
    where package_id::text = any(string_to_array(${ids.join(",")}, ',')) order by created_at` : [];
  const ev = ids.length ? await sql`select package_id, reservation_id, actor, action, details, created_at from reservation_events
    where package_id::text = any(string_to_array(${ids.join(",")}, ',')) order by id` : [];
  const pix = await getPix();
  const packages = rows.map((r) => ({ ...toPackage(r), name: r.name, apartment: r.apartment ?? null, plate: r.plate ?? null, phone: r.phone ?? null,
    carBrand: r.car_brand ?? null, carModel: r.car_model ?? null, carColor: r.car_color ?? null, notes: r.notes ?? null, listPriceCents: r.list_price_cents as number,
    pixCode: pixPayload(pix, r.price_cents),
    checkins: ck.filter((c) => c.packageId === r.id),
    receipts: rec.filter((c) => c.package_id === r.id).map((c) => ({ id: c.id as string, actor: c.actor as string, mime: c.mime as string, createdAt: iso(c.created_at)! })),
    events: ev.filter((e) => e.package_id === r.id).map((e) => ({ reservationId: e.reservation_id ?? null, actor: e.actor as string, action: e.action as string, details: json(e.details), createdAt: iso(e.created_at)! })) }));
  const missing = [!pix.key && "chave", !pix.name && "nome do recebedor", !pix.city && "cidade"].filter(Boolean) as string[];
  return { plans: await getPackagePlans(), packages, pix: { key: pix.key, missing } };
}

// ----- Venda -----
export type Sale = { planId: string; priceCents: number; validUntil?: string; name: string; apartment?: string | null; plate?: string | null;
  phone?: string | null; carBrand?: string | null; carModel?: string | null; carColor?: string | null; notes?: string | null };

/** Admin cria a venda. Preço cobrado entre o mínimo e o de tabela do plano. Devolve o código de acesso (mostrado UMA vez). */
export async function createSale(i: Sale) {
  const plan: PackagePlan | undefined = (await getPackagePlans()).find((p) => p.id === i.planId);
  if (!plan || !plan.active) throw new UserError("Plano não encontrado ou desativado em Configurações.");
  if (!identifies(i)) throw new UserError("Informe o nome e o apartamento ou a placa da pessoa (é assim que o sistema reconhece o dono do pacote).");
  if (i.priceCents < plan.minPriceCents) throw new UserError(`O preço mínimo do plano “${plan.name}” é ${brl(plan.minPriceCents)}.`);
  const today = brtDay(new Date());
  const validUntil = i.validUntil ?? addDays(today, plan.validityDays);
  if (validUntil < today) throw new UserError("A validade não pode terminar antes de hoje.");
  const code = randomBytes(9).toString("base64url"); // 72 bits; o banco guarda só o hash
  const details = JSON.stringify({ plano: plan.name, tipo: plan.kind, usos: plan.uses, preco: brl(i.priceCents), tabela: brl(plan.priceCents),
    ...(i.priceCents !== plan.priceCents && { desconto: brl(plan.priceCents - i.priceCents) }), validade: validUntil });
  const [r] = await sql`with p as (insert into use_packages (plan_id, plan_name, plan_kind, uses_total, list_price_cents, price_cents, valid_until,
        access_hash, name, apartment, plate, phone, car_brand, car_model, car_color, notes)
      values (${plan.id}, ${plan.name}, ${plan.kind}, ${plan.uses}, ${plan.priceCents}, ${i.priceCents}, ${validUntil}::date, ${hashCode(code)},
        ${i.name}, ${i.apartment || null}, ${i.plate || null}, ${i.phone || null}, ${i.carBrand || null}, ${i.carModel || null}, ${i.carColor || null}, ${i.notes || null})
      returning id)
    insert into reservation_events (reservation_id, package_id, actor, action, details)
    select null, p.id, 'admin', 'pacote_vendido', ${details}::jsonb from p returning package_id as id`;
  return { id: r.id as string, code, validUntil };
}

// ----- Ações do admin sobre a venda (cada uma com evento no mesmo comando) -----
/** Marca como pago (o admin conferiu o dinheiro). Anexar comprovante NÃO faz isso. */
export async function markPaid(id: string) {
  const r = await sql`with u as (update use_packages set payment_status = 'pago', paid_at = now(), updated_at = now()
      where id = ${id} and payment_status = 'pendente' and status = 'ativo' returning id, price_cents)
    insert into reservation_events (reservation_id, package_id, actor, action, details)
    select null, u.id, 'admin', 'pacote_pago', jsonb_build_object('valor_cents', u.price_cents) from u returning 1`;
  if (r.length) return true;
  const [p] = await sql`select payment_status, status from use_packages where id = ${id}`;
  if (!p) return null;
  throw new UserError(p.status === "cancelado" ? "Pacote cancelado." : "Este pacote já está pago.");
}

export async function extendValidity(id: string, validUntil: string, note: string) {
  const [cur] = await sql`select valid_until::text as v, status from use_packages where id = ${id}`;
  if (!cur) return null;
  if (cur.status === "cancelado") throw new UserError("Pacote cancelado.");
  if (validUntil <= cur.v) throw new UserError(`A nova validade precisa ser depois de ${cur.v.split("-").reverse().join("/")}.`);
  await sql`with u as (update use_packages set valid_until = ${validUntil}::date, updated_at = now() where id = ${id} and status = 'ativo' returning id)
    insert into reservation_events (reservation_id, package_id, actor, action, details)
    select null, u.id, 'admin', 'pacote_validade_estendida', jsonb_build_object('de', ${cur.v}::text, 'para', ${validUntil}::text, 'motivo', ${note}::text) from u`;
  return true;
}

/** Soma ou tira usos (ex.: brinde, compensação, correção). O banco recusa deixar o saldo negativo. */
export async function adjustUses(id: string, delta: number, note: string) {
  const [cur] = await sql`select status from use_packages where id = ${id}`;
  if (!cur) return null;
  if (cur.status === "cancelado") throw new UserError("Pacote cancelado.");
  try {
    await tx([LOCK, q`with u as (insert into use_package_uses (package_id, kind, amount, note) values (${id}::uuid, 'ajuste', ${delta}, ${note}) returning package_id)
      insert into reservation_events (reservation_id, package_id, actor, action, details)
      select null, u.package_id, 'admin', 'pacote_ajuste', jsonb_build_object('usos', ${delta}::int, 'motivo', ${note}::text) from u`]);
  } catch (e: any) {
    if (e?.code === "P0001") throw new UserError("Esse ajuste deixaria o saldo de usos negativo.");
    throw e;
  }
  return true;
}

/** Gera um código novo (o anterior para de funcionar; aparelhos já ligados ao pacote continuam ligados). */
export async function newAccessCode(id: string) {
  const code = randomBytes(9).toString("base64url");
  const r = await sql`with u as (update use_packages set access_hash = ${hashCode(code)}, updated_at = now() where id = ${id} returning id)
    insert into reservation_events (reservation_id, package_id, actor, action, details) select null, u.id, 'admin', 'pacote_codigo_novo', '{}'::jsonb from u returning 1`;
  return r.length ? code : null;
}

export async function logPackageCharge(id: string) {
  const r = await sql`insert into reservation_events (reservation_id, package_id, actor, action, details)
    select null, id, 'admin', 'pacote_cobranca_aberta', jsonb_build_object('valor_cents', price_cents) from use_packages where id = ${id} returning 1`;
  return r.length > 0;
}

/**
 * Devolve ao pacote o uso de cada check-in cancelado ou excluído que ainda está "gasto" (idempotente: rodar de novo
 * não devolve duas vezes). Só USOS: nunca mexe em dinheiro nem cria crédito.
 */
function returnUsesQ(pkgId: string, actor: Actor | "sistema", rid: string | null) {
  return q`with alvo as (
      select r.id, r.package_id from reservations r
      where r.package_id = ${pkgId}::uuid and (${rid}::uuid is null or r.id = ${rid}::uuid)
        and (r.status = 'cancelada' or r.deleted_at is not null)
        and coalesce((select sum(u.amount) from use_package_uses u where u.reservation_id = r.id), 0) = -1),
    ins as (insert into use_package_uses (package_id, reservation_id, kind, amount) select package_id, id, 'devolucao', 1 from alvo returning reservation_id, package_id),
    ev as (insert into reservation_events (reservation_id, package_id, actor, action, details)
      select reservation_id, package_id, ${actor}, 'pacote_uso_devolvido', '{}'::jsonb from ins returning 1)
    select count(*)::int as n from ins`;
}
/** Para os fluxos antigos (editor do admin, excluir): depois de cancelar/excluir um check-in, devolve o uso. */
export async function reconcilePackageUses(pkgId: string, actor: Actor | "sistema", rid?: string) {
  const [, rows] = await tx([LOCK, returnUsesQ(pkgId, actor, rid ?? null)]);
  return Number(rows[0]?.n ?? 0);
}

/** Cancela o pacote: check-ins futuros são cancelados (o uso volta, só para o histórico fechar). Os já usados ficam. */
export async function cancelPackage(id: string, note: string) {
  const [cur] = await sql`select status from use_packages where id = ${id}`;
  if (!cur) return null;
  if (cur.status === "cancelado") throw new UserError("Este pacote já está cancelado.");
  await tx([LOCK,
    q`with u as (update use_packages set status = 'cancelado', updated_at = now() where id = ${id}::uuid and status = 'ativo' returning id)
      insert into reservation_events (reservation_id, package_id, actor, action, details) select null, u.id, 'admin', 'pacote_cancelado', jsonb_build_object('motivo', ${note}::text) from u`,
    q`with c as (update reservations set status = 'cancelada', updated_at = now()
        where package_id = ${id}::uuid and deleted_at is null and status in ('pendente', 'confirmada') and start_at > now() returning id, package_id)
      insert into reservation_events (reservation_id, package_id, actor, action, details)
      select id, package_id, 'admin', 'status_alterado', jsonb_build_object('to', 'cancelada', 'motivo', 'pacote cancelado') from c`,
    returnUsesQ(id, "admin", null)]);
  return true;
}

// ----- Check-in -----
async function clashMessage(start: Date, end: Date): Promise<string> {
  // Igual ao createPublic: se o choque é com um bloqueio que tem motivo público, conta o motivo; reserva de outra pessoa é só "ocupado"
  const [b] = await sql`select public_reason from reservations where deleted_at is null and status = 'bloqueada' and coalesce(public_reason, '') <> ''
    and tstzrange(start_at, end_at, '[)') && tstzrange(${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz, '[)') order by start_at limit 1`;
  if (b) return `Esse dia está bloqueado pelo responsável da garagem. Motivo: ${b.public_reason}`;
  const [blk] = await sql`select 1 from reservations where deleted_at is null and status = 'bloqueada'
    and tstzrange(start_at, end_at, '[)') && tstzrange(${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz, '[)') limit 1`;
  return blk ? "Esse dia está bloqueado pelo responsável da garagem." : "A vaga já está ocupada nesse período. Escolha outro dia.";
}

/**
 * Check-in no dia `day` (Brasília). Vizinho: só pacotes do próprio aparelho (a rota confere), dentro da antecedência
 * máxima e enquanto a janela não acabou (hoje vale mesmo depois do início: a reserva grava a janela inteira).
 * Admin: pode lançar dia passado (ela esqueceu de marcar). Os dois: pacote pago, ativo, na validade, com saldo,
 * 1 por dia, sem conflito com outra reserva ou bloqueio.
 */
export async function checkin(pkgId: string, day: string, actor: Actor) {
  const [p] = await sql`select id, plan_kind, status, payment_status, valid_until::text as valid_until, name, apartment, plate from use_packages where id = ${pkgId}`;
  if (!p) return null;
  const now = Date.now(), today = brtDay(new Date(now));
  if (p.status === "cancelado") throw new UserError("Este pacote foi cancelado.");
  if (p.payment_status !== "pago") throw new ForbiddenError("O pagamento do pacote ainda não foi confirmado pelo responsável. Depois de pagar, envie o comprovante; o check-in libera quando ele confirmar.");
  if (day > p.valid_until) throw new UserError(`O pacote vale até ${p.valid_until.split("-").reverse().join("/")}.`);
  const pricing = await getPricing();
  const win = packageWindow(p.plan_kind, day, pricing);
  if (actor === "vizinho") {
    if (+win.end <= now) throw new UserError("Esse dia já passou. Se você usou a vaga e esqueceu de marcar, fale com o responsável.");
    const advance = await getAdvanceDays();
    if (day > brtDay(new Date(now + advance * 86_400_000))) throw new UserError(`Só dá para marcar com até ${advance} dias de antecedência.`);
  } else if (day > addDays(today, RULES.advanceDaysMax)) throw new UserError(`Só dá para lançar até ${RULES.advanceDaysMax} dias à frente.`);

  const [dup] = await sql`select 1 from reservations where package_id = ${pkgId} and package_day = ${day}::date and deleted_at is null and status <> 'cancelada'`;
  if (dup) throw new ConflictError("Já existe check-in deste pacote nesse dia.");
  // Reservas da PRÓPRIA pessoa que encostam na janela (ex.: diárias seguidas): a janela se ajusta em vez de dar conflito
  const near = await sql`select start_at, end_at, package_id, name, apartment, plate from reservations
    where deleted_at is null and status in ('pendente','confirmada','em_andamento','irregular')
      and tstzrange(start_at, end_at, '[)') && tstzrange(${win.start.toISOString()}::timestamptz, ${win.end.toISOString()}::timestamptz, '[)')`;
  const own = near.filter((r) => r.package_id === pkgId || sameOwner(p as Who, r as Who)).map((r) => ({ start: new Date(r.start_at), end: new Date(r.end_at) }));
  const w = trimWindow(win, own);
  if (!w) throw new ConflictError("Você já tem reserva cobrindo todo esse período.");
  if (actor === "vizinho" && +w.end <= now) throw new UserError("Esse dia já passou.");

  const breakdown = { periods: [], totalCents: 0, checkoutTime: pricing.checkoutTime };
  const src = actor === "admin" ? "admin" : "vizinho";
  let rows: Row[];
  try {
    [, rows] = await tx([LOCK, checkinQ(pkgId, day, w.start, w.end, actor, src, breakdown)]);
  } catch (e: any) {
    if (e?.code === "23P01") throw new ConflictError(await clashMessage(w.start, w.end));
    if (e?.code === "23505") throw new ConflictError("Já existe check-in deste pacote nesse dia.");
    if (e?.code === "P0001") throw new UserError("O pacote não tem mais usos disponíveis.");
    throw e;
  }
  const r = rows[0];
  if (!r) return null;
  if (r.id) return { id: r.id as string, day, start: w.start.toISOString(), end: w.end.toISOString(), n: Number(r.used) + 1, of: Number(r.total_eff) };
  // Nada foi gravado: diz por quê (o estado foi relido DENTRO do lock, então reflete quem chegou antes)
  if (r.dup) throw new ConflictError("Já existe check-in deste pacote nesse dia.");
  if (r.status === "cancelado") throw new UserError("Este pacote foi cancelado.");
  if (r.payment_status !== "pago") throw new ForbiddenError("O pagamento do pacote ainda não foi confirmado.");
  if (day > String(r.valid_until)) throw new UserError("O pacote venceu.");
  throw new UserError("O pacote não tem mais usos disponíveis.");
}

/** Um comando só (depois do LOCK): confere tudo de novo e grava reserva + uso + evento juntos, ou nada. */
function checkinQ(pkgId: string, day: string, start: Date, end: Date, actor: Actor, source: string, breakdown: object): Query {
  return q`with p as (
      select pk.*, pk.valid_until::text as vu,
        (pk.uses_total + coalesce((select sum(u.amount) from use_package_uses u where u.package_id = pk.id and u.kind = 'ajuste'), 0))::int as total_eff,
        (-coalesce((select sum(u.amount) from use_package_uses u where u.package_id = pk.id and u.kind <> 'ajuste'), 0))::int as used,
        exists (select 1 from reservations x where x.package_id = pk.id and x.package_day = ${day}::date and x.deleted_at is null and x.status <> 'cancelada') as dup
      from use_packages pk where pk.id = ${pkgId}::uuid),
    ok as (select * from p where status = 'ativo' and payment_status = 'pago' and ${day}::date <= valid_until and used < total_eff and not dup),
    r as (insert into reservations (start_at, end_at, status, source, total_cents, fee_cents, payment_status, paid_at, price_breakdown,
        name, apartment, car_brand, car_model, car_color, plate, phone, package_id, package_day)
      select ${start.toISOString()}, ${end.toISOString()}, 'confirmada', ${source}, 0, 0, 'pago', now(),
        ${JSON.stringify(breakdown)}::jsonb || jsonb_build_object('packageUse', jsonb_build_object('n', ok.used + 1, 'of', ok.total_eff, 'plan', ok.plan_name, 'kind', ok.plan_kind, 'day', ${day}::text)),
        ok.name, ok.apartment, ok.car_brand, ok.car_model, ok.car_color, ok.plate, ok.phone, ok.id, ${day}::date
      from ok returning id, package_id),
    u as (insert into use_package_uses (package_id, reservation_id, kind, amount) select package_id, id, 'uso', -1 from r returning 1),
    e as (insert into reservation_events (reservation_id, package_id, actor, action, details)
      select r.id, r.package_id, ${actor}, 'pacote_uso_consumido', jsonb_build_object('dia', ${day}::text, 'entrada', ${fmtBR(start)}::text, 'saida', ${fmtBR(end)}::text,
        'uso', ok.used + 1, 'de', ok.total_eff) from r, ok returning 1)
    select (select id from r) as id, p.status, p.payment_status, p.vu as valid_until, p.used, p.total_eff, p.dup from p`;
}

/**
 * Cancela um check-in e devolve o uso. Vizinho: só check-in FUTURO de pacote do próprio aparelho (a rota confere o pacote).
 * Admin: qualquer check-in ativo do pacote. Nunca cria crédito em dinheiro (a reserva vale R$ 0).
 */
export async function cancelCheckin(pkgId: string, rid: string, actor: Actor) {
  const futureOnly = actor === "vizinho";
  const [, upd] = await tx([LOCK,
    q`with c as (update reservations set status = 'cancelada', updated_at = now()
        where id = ${rid}::uuid and package_id = ${pkgId}::uuid and deleted_at is null and status not in ('cancelada', 'bloqueada')
          and (not ${futureOnly}::boolean or (start_at > now() and status in ('pendente', 'confirmada'))) returning id, package_id, status)
      insert into reservation_events (reservation_id, package_id, actor, action, details)
      select id, package_id, ${actor}, 'status_alterado', jsonb_build_object('to', 'cancelada', 'checkin_pacote', true) from c returning reservation_id`,
    returnUsesQ(pkgId, actor, rid)]);
  return upd.length > 0;
}

// ----- Comprovantes -----
const MAX_RECEIPTS = 3;
/** Vizinho: até 3, só com pagamento pendente. Admin: até 6, a qualquer momento. Anexar NÃO marca como pago. */
export async function addPackageReceipt(id: string, bytes: Buffer, mime: string, actor: Actor) {
  const [ok] = await sql`select payment_status, status, (select count(*) from use_package_receipts c where c.package_id = use_packages.id) as n
    from use_packages where id = ${id}`;
  if (!ok) return false;
  if (actor === "vizinho" && (ok.status === "cancelado" || ok.payment_status === "pago")) throw new UserError("Este pacote já está pago ou cancelado.");
  const max = actor === "vizinho" ? MAX_RECEIPTS : MAX_RECEIPTS * 2;
  if (Number(ok.n) >= max) throw new UserError(`Limite de ${max} comprovantes por pacote.`);
  await sql`with c as (insert into use_package_receipts (package_id, actor, mime, data) values (${id}, ${actor}, ${mime}, decode(${bytes.toString("base64")}, 'base64')) returning id)
    insert into reservation_events (reservation_id, package_id, actor, action, details)
    select null, ${id}::uuid, ${actor}, 'pacote_comprovante', jsonb_build_object('comprovante', c.id) from c`;
  return true;
}
export async function getPackageReceipt(id: string) {
  const [c] = await sql`select mime, encode(data, 'base64') as b64 from use_package_receipts where id = ${id}`;
  return c ? { mime: c.mime as string, bytes: Buffer.from(c.b64, "base64") } : null;
}
