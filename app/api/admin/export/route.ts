import { requireAdmin } from "@/lib/auth";
import { iso, json, sql } from "@/lib/db";
import { fmtBR } from "@/lib/time";
export const dynamic = "force-dynamic";

// Backup feito pelo admin. O Neon gratuito só guarda 6 h de histórico para restaurar, então vale baixar de vez em quando.
// Vai: reservas (sem o hash do código de acompanhamento), histórico de eventos, créditos, pacotes de usos e configurações. Não vai: fotos e
// comprovantes (são binários grandes; ficam no banco) nem o "admin_epoch" (controle interno de sessão).
// ?format=csv = só as reservas, para abrir no Excel/Planilhas.
export async function GET(req: Request) {
  const denied = await requireAdmin(); if (denied) return denied;
  const day = new Date().toISOString().slice(0, 10);
  const reservations = (await sql`select r.id, r.start_at, r.end_at, r.status, r.source, r.total_cents, r.fee_cents, r.payment_status, r.paid_at,
      r.name, r.apartment, r.car_brand, r.car_model, r.car_color, r.plate, r.phone, r.notes, r.price_breakdown, r.created_at, r.updated_at, r.deleted_at,
      r.package_id, r.package_day::text as package_day,
      (select count(*)::int from reservation_photos p where p.reservation_id = r.id) as photo_count,
      (select count(*)::int from payment_receipts c where c.reservation_id = r.id) as receipt_count,
      coalesce((select sum(u.amount_cents) from credit_uses u where u.reservation_id = r.id), 0)::int as credit_cents
    from reservations r order by r.start_at`).map((r) => ({ ...r, price_breakdown: json(r.price_breakdown) ?? null,
      start_at: iso(r.start_at), end_at: iso(r.end_at), paid_at: iso(r.paid_at), created_at: iso(r.created_at), updated_at: iso(r.updated_at), deleted_at: iso(r.deleted_at) }));
  const headers = (type: string, ext: string) => ({ "Content-Type": type, "Cache-Control": "private, no-store", "Content-Disposition": `attachment; filename="garagem-backup-${day}.${ext}"` });

  if (new URL(req.url).searchParams.get("format") === "csv") {
    const cols: [string, (r: any) => unknown][] = [["id", (r) => r.id], ["entrada", (r) => fmtBR(r.start_at)], ["saída", (r) => fmtBR(r.end_at)],
      ["status", (r) => r.status], ["origem", (r) => r.source], ["valor", (r) => (r.total_cents / 100).toFixed(2).replace(".", ",")], ["taxa incluída", (r) => (r.fee_cents / 100).toFixed(2).replace(".", ",")],
      ["abatido com crédito", (r) => (r.credit_cents / 100).toFixed(2).replace(".", ",")],
      ["pagamento", (r) => (r.status === "cancelada" ? "sem cobrança" : r.payment_status)], ["pago em", (r) => (r.paid_at ? fmtBR(r.paid_at) : "")], ["nome", (r) => r.name], ["apto", (r) => r.apartment],
      ["marca", (r) => r.car_brand], ["modelo", (r) => r.car_model], ["cor", (r) => r.car_color], ["placa", (r) => r.plate], ["telefone", (r) => r.phone],
      ["observações", (r) => r.notes], ["pacote", (r) => r.package_id ?? ""], ["dia do pacote", (r) => r.package_day ?? ""], ["excluída em", (r) => (r.deleted_at ? fmtBR(r.deleted_at) : "")]];
    // ; como separador (Excel em pt-BR). Célula começando com = + - @ vira texto: o vizinho digita o nome, e sem isso
    // um "=HIPERLINK(...)" viraria fórmula ao abrir a planilha (CSV injection).
    const cell = (v: unknown) => { let t = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
    const csv = "﻿" + [cols.map(([h]) => cell(h)).join(";"), ...reservations.map((r) => cols.map(([, f]) => cell(f(r))).join(";"))].join("\r\n");
    return new Response(csv, { headers: headers("text/csv; charset=utf-8", "csv") });
  }

  const events = (await sql`select id, reservation_id, package_id, actor, action, details, created_at from reservation_events order by id`)
    .map((e) => ({ ...e, details: json(e.details), created_at: iso(e.created_at) }));
  // crédito: lotes (dinheiro recebido) e usos (abatimentos, devoluções e baixas)
  const credits = (await sql`select * from credits order by created_at, id`).map((c) => ({ ...c, created_at: iso(c.created_at) }));
  const creditUses = (await sql`select * from credit_uses order by id`).map((u) => ({ ...u, created_at: iso(u.created_at) }));
  const creditRequests = (await sql`select * from credit_requests order by created_at`).map((r) => ({ ...r, created_at: iso(r.created_at), updated_at: iso(r.updated_at), decided_at: iso(r.decided_at) }));
  // pacotes de usos (sem o hash do código de acesso) e a razão de usos (check-ins, devoluções e ajustes)
  const usePackages = (await sql`select id, plan_id, plan_name, plan_kind, uses_total, list_price_cents, price_cents, valid_until::text as valid_until, payment_status, paid_at,
      status, name, apartment, plate, phone, car_brand, car_model, car_color, notes, created_at, updated_at,
      (select count(*)::int from use_package_receipts c where c.package_id = p.id) as receipt_count from use_packages p order by created_at`)
    .map((p) => ({ ...p, paid_at: iso(p.paid_at), created_at: iso(p.created_at), updated_at: iso(p.updated_at) }));
  const usePackageUses = (await sql`select * from use_package_uses order by id`).map((u) => ({ ...u, created_at: iso(u.created_at) }));
  const settings = Object.fromEntries((await sql`select key, value from settings where key <> 'admin_epoch' order by key`).map((s) => [s.key, json(s.value)]));
  const body = JSON.stringify({ exportedAt: new Date().toISOString(), reservations, events, credits, creditUses, creditRequests, usePackages, usePackageUses, settings }, null, 2);
  return new Response(body, { headers: headers("application/json; charset=utf-8", "json") });
}
