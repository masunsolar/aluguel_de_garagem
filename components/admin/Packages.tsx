"use client";
import { useEffect, useMemo, useState } from "react";
import { api, fmtDT } from "@/lib/client";
import { brl } from "@/lib/pricing";
import { prepareReceipt } from "@/lib/image";
import { addDays, PACKAGE_KIND_LABEL, PACKAGE_STATE_LABEL, type PackagePlan, type PackageState } from "@/lib/packages";
import { packageChargeMessage, waLink, waNumber } from "@/lib/whatsapp";
import { brtDay } from "@/lib/time";

// Painel "Pacotes": vender um pacote de usos, cobrar no WhatsApp com o PIX no valor certo, marcar pago, comprovantes,
// lançar/cancelar check-in pela moradora, ajustar usos, estender validade e cancelar (sempre com motivo).
type Checkin = { id: string; day: string; start: string; end: string; status: string; source: string };
type Receipt = { id: string; actor: string; mime: string; createdAt: string };
type Ev = { reservationId: string | null; actor: string; action: string; details: any; createdAt: string };
type Pkg = { id: string; planName: string; kind: "pernoite" | "diaria"; usesTotal: number; usesUsed: number; remaining: number; priceCents: number; listPriceCents: number;
  validUntil: string; paymentStatus: string; paidAt: string | null; status: string; state: PackageState; createdAt: string; receiptCount: number;
  name: string; apartment: string | null; plate: string | null; phone: string | null; carBrand: string | null; carModel: string | null; carColor: string | null; notes: string | null;
  pixCode: string | null; checkins: Checkin[]; receipts: Receipt[]; events: Ev[] };
type Data = { plans: PackagePlan[]; packages: Pkg[]; pix: { key: string; missing: string[] } };

const inp = "mt-1 w-full rounded-lg border border-asfalto/20 bg-white px-3 py-2";
const cents = (v: string) => Math.round(Number(String(v).replace(",", ".")) * 100) || 0;
const dmy = (d: string) => d.split("-").reverse().join("/");
const STATE_CLS: Record<PackageState, string> = { ativo: "bg-livre/15 text-livre", aguardando_pagamento: "bg-faixa/30", esgotado: "bg-asfalto/10", expirado: "bg-ocupado/10 text-ocupado", cancelado: "bg-asfalto/10 text-asfalto/60" };
const who = (p: { name: string; apartment: string | null; plate: string | null }) => [p.name, p.apartment && `apto ${p.apartment}`, p.plate].filter(Boolean).join(" • ");

function describe(e: Ev) {
  const d = e.details ?? {};
  switch (e.action) {
    case "pacote_vendido": return `Venda criada: ${d.plano}, ${d.preco}${d.desconto ? ` (desconto de ${d.desconto} sobre ${d.tabela})` : ""}, válido até ${dmy(d.validade ?? "")}`;
    case "pacote_pago": return `Marcado como pago (${brl(d.valor_cents ?? 0)})`;
    case "pacote_uso_consumido": return `Check-in ${dmy(d.dia ?? "")} (${d.entrada} → ${d.saida}) • uso ${d.uso} de ${d.de}`;
    case "pacote_uso_devolvido": return "Check-in cancelado: uso devolvido ao pacote";
    case "pacote_validade_estendida": return `Validade: ${dmy(d.de ?? "")} → ${dmy(d.para ?? "")} • ${d.motivo}`;
    case "pacote_ajuste": return `Ajuste de usos: ${d.usos > 0 ? "+" : ""}${d.usos} • ${d.motivo}`;
    case "pacote_cancelado": return `Pacote cancelado • ${d.motivo}`;
    case "pacote_codigo_novo": return "Código de acesso novo gerado (o anterior parou de valer)";
    case "pacote_comprovante": return "Comprovante anexado";
    case "pacote_cobranca_aberta": return "Cobrança aberta no WhatsApp";
    case "excluida": return "Check-in excluído pelo administrador";
    default: return e.action;
  }
}

async function uploadReceipt(id: string, file: File) {
  const { blob, name } = await prepareReceipt(file);
  const fd = new FormData(); fd.append("file", blob, name);
  const r = await fetch(`/api/admin/pacotes/${id}/comprovante`, { method: "POST", body: fd });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Não foi possível anexar o comprovante.");
}

export default function Packages({ onChanged }: { onChanged: () => void }) {
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState(""); const [info, setInfo] = useState(""); const [busy, setBusy] = useState("");
  const [openId, setOpenId] = useState(""); const [all, setAll] = useState(false); const [selling, setSelling] = useState(false);
  const [charge, setCharge] = useState<{ pkg: Pkg; code: string | null } | null>(null);
  const load = () => api("/api/admin/pacotes").then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []); // eslint-disable-line

  async function run(key: string, fn: () => Promise<string>) {
    setErr(""); setInfo(""); setBusy(key);
    try { setInfo(await fn()); await load(); onChanged(); } catch (e) { setErr((e as Error).message); }
    setBusy("");
  }
  const act = (p: Pkg, body: object) => api(`/api/admin/pacotes/${p.id}`, "POST", body);
  const askReason = (q: string) => { const v = prompt(q); return v === null ? null : v.trim(); };

  if (!d) return <section className="rounded-2xl bg-white p-4">{err ? <p className="text-ocupado">{err}</p> : <p className="animate-pulse text-asfalto/60">Carregando pacotes…</p>}</section>;
  const list = d.packages.filter((p) => all || ["ativo", "aguardando_pagamento"].includes(p.state));

  return (
    <section className="space-y-4 rounded-2xl bg-white p-4" aria-label="Pacotes de usos">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-xl font-bold">Pacotes de usos</h2>
        <label className="text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> mostrar vencidos, esgotados e cancelados</label>
        {!selling && <button onClick={() => setSelling(true)} className="rounded-lg bg-faixa px-3 py-2 font-semibold">+ Vender pacote</button>}
      </div>
      {d.pix.missing.length > 0 && <p role="alert" className="rounded-lg bg-faixa/20 p-3 text-sm">⚠️ PIX incompleto em Configurações (falta: <b>{d.pix.missing.join(", ")}</b>). Sem isso a cobrança vai sem o “copia e cola” com o valor{d.pix.key ? " (só com a chave)" : " e sem chave"}.</p>}
      {info && <p role="status" className="rounded-lg bg-livre/10 p-3 text-sm text-livre">{info}</p>}
      {err && <p role="alert" className="rounded-lg bg-ocupado/10 p-3 text-sm text-ocupado">{err}</p>}

      {selling && <NewSale plans={d.plans.filter((p) => p.active)} onCancel={() => setSelling(false)} onDone={async (r) => {
        setSelling(false); await load(); onChanged();
        const pkg = (await api("/api/admin/pacotes")).packages.find((p: Pkg) => p.id === r.id);
        if (pkg) setCharge({ pkg, code: r.code });
      }} />}
      {charge && <ChargeBox pkg={charge.pkg} code={charge.code} pixKey={d.pix.key} onClose={() => { setCharge(null); load(); }} />}

      {list.length === 0 && <p className="text-sm text-asfalto/60">{all ? "Nenhum pacote vendido ainda." : "Nenhum pacote ativo ou aguardando pagamento."}</p>}
      <ul className="divide-y divide-asfalto/10">{list.map((p) => {
        const open = openId === p.id, active = p.status !== "cancelado";
        return (
          <li key={p.id} className="py-2">
            <button onClick={() => setOpenId(open ? "" : p.id)} className="flex w-full flex-wrap items-center gap-2 text-left">
              <span className="mr-auto"><b>{who(p)}</b><span className="block text-sm text-asfalto/70">{p.planName} • {brl(p.priceCents)} • válido até {dmy(p.validUntil)}</span></span>
              <span className="text-sm"><b>{p.remaining}</b> de {p.usesTotal} usos</span>
              <span className={`rounded-full px-3 py-1 text-sm ${STATE_CLS[p.state]}`}>{PACKAGE_STATE_LABEL[p.state]}</span>
              <span aria-hidden>{open ? "▴" : "▾"}</span>
            </button>
            {open && <div className="mt-2 space-y-3 rounded-xl bg-concreto p-3 text-sm">
              <p className="text-asfalto/70">{[p.carBrand, p.carModel, p.carColor].filter(Boolean).join(" ") || "Sem veículo padrão"}{p.phone ? ` • WhatsApp ${p.phone}` : ""} • vendido em {fmtDT(p.createdAt)}{p.priceCents !== p.listPriceCents ? ` • tabela ${brl(p.listPriceCents)}` : ""}{p.notes ? ` • ${p.notes}` : ""}</p>

              <div className={`rounded-lg border p-3 ${p.paymentStatus === "pago" ? "border-livre bg-white" : "border-faixa bg-faixa/10"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <b className="mr-auto">Pagamento: {p.paymentStatus === "pago" ? <span className="text-livre">pago em {fmtDT(p.paidAt!)}</span> : `pendente (${brl(p.priceCents)})`}</b>
                  {p.paymentStatus !== "pago" && active && <>
                    <button disabled={!!busy} onClick={() => {
                      const fresh = confirm("O código de acesso só aparece uma vez. Gerar um código NOVO para mandar junto na mensagem?\n\nOK = gerar código novo (o anterior para de valer; aparelhos já ligados continuam)\nCancelar = mandar a cobrança sem código");
                      if (!fresh) { setCharge({ pkg: p, code: null }); return; }
                      run(p.id, async () => { const r = await act(p, { action: "novo_codigo" }); setCharge({ pkg: p, code: r.code }); return "Código novo gerado."; });
                    }} className="rounded-lg border border-livre bg-white px-3 py-1.5 font-semibold text-livre">Cobrar no WhatsApp</button>
                    <button disabled={!!busy} onClick={() => confirm(`Confirmar que você RECEBEU ${brl(p.priceCents)} de ${p.name}? Isso libera os check-ins.`) && run(p.id, async () => { await act(p, { action: "pagar" }); return "Pacote marcado como pago."; })}
                      className="rounded-lg bg-livre px-3 py-1.5 font-semibold text-white">Marcar como pago</button>
                  </>}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {p.receipts.length === 0 ? <span className="text-asfalto/60">Nenhum comprovante.</span> : p.receipts.map((c) => (
                    <a key={c.id} href={`/api/admin/package-receipts/${c.id}`} target="_blank" className="block w-20 text-center text-xs underline">
                      {c.mime === "application/pdf" ? <span className="flex aspect-square items-center justify-center rounded-lg bg-white text-2xl">📄</span>
                        : <img src={`/api/admin/package-receipts/${c.id}`} alt="Comprovante" className="aspect-square w-full rounded-lg object-cover" />}
                      {c.actor === "admin" ? "você" : "moradora"} • {fmtDT(c.createdAt).slice(0, 5)}</a>))}
                  <label className="cursor-pointer underline">Anexar comprovante<input type="file" accept="image/*,application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) run(p.id, async () => { await uploadReceipt(p.id, f); return "Comprovante anexado (o pagamento continua como está até você marcar)."; }); }} /></label>
                </div>
              </div>

              <div>
                <h4 className="font-semibold">Check-ins</h4>
                {p.checkins.length === 0 && <p className="text-asfalto/60">Nenhum ainda.</p>}
                <ul className="mt-1 space-y-1">{p.checkins.map((c) => (
                  <li key={c.id} className={`flex flex-wrap items-center gap-2 ${c.status === "cancelada" ? "text-asfalto/50 line-through" : ""}`}>
                    <span className="mr-auto">{dmy(c.day)} • {fmtDT(c.start)} → {fmtDT(c.end)}{c.source === "admin" ? " • lançado por você" : ""}</span>
                    {c.status !== "cancelada" && <button disabled={!!busy} onClick={() => confirm(`Cancelar o check-in de ${dmy(c.day)}? O uso volta para o pacote.`) && run(c.id, async () => { await act(p, { action: "cancelar_checkin", reservationId: c.id }); return "Check-in cancelado; o uso voltou ao pacote."; })} className="text-xs text-ocupado underline">cancelar</button>}
                  </li>))}</ul>
                {active && <DayAction label="Lançar check-in por ela" button="Lançar" min={addDays(brtDay(new Date()), -60)} max={p.validUntil} busy={!!busy}
                  onSubmit={(day) => run(p.id, async () => { const r = await act(p, { action: "checkin", day }); return `Check-in de ${dmy(day)} lançado (uso ${r.n} de ${r.of}).`; })} />}
              </div>

              {active && <div className="grid gap-2 sm:grid-cols-2">
                <form className="rounded-lg bg-white p-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const delta = Number(f.get("delta")), note = String(f.get("note") ?? "").trim();
                  run(p.id, async () => { await act(p, { action: "ajustar", delta, note }); return `Ajuste de ${delta > 0 ? "+" : ""}${delta} uso(s) registrado.`; }); }}>
                  <b>Ajustar usos</b>
                  <div className="flex gap-2"><label className="w-24">+/−<input name="delta" type="number" min={-365} max={365} required className={inp} placeholder="ex.: 2" /></label>
                    <label className="flex-1">Motivo<input name="note" required minLength={3} maxLength={300} className={inp} placeholder="ex.: brinde, correção" /></label></div>
                  <button disabled={!!busy} className="mt-2 rounded-lg border border-asfalto/30 px-3 py-1.5">Ajustar</button>
                </form>
                <form className="rounded-lg bg-white p-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); const validUntil = String(f.get("until")), note = String(f.get("note") ?? "").trim();
                  run(p.id, async () => { await act(p, { action: "estender", validUntil, note }); return `Validade estendida até ${dmy(validUntil)}.`; }); }}>
                  <b>Estender validade</b>
                  <div className="flex gap-2"><label className="w-40">Até<input name="until" type="date" required min={addDays(p.validUntil, 1)} defaultValue={addDays(p.validUntil, 7)} className={inp} /></label>
                    <label className="flex-1">Motivo<input name="note" required minLength={3} maxLength={300} className={inp} placeholder="ex.: viajou" /></label></div>
                  <button disabled={!!busy} className="mt-2 rounded-lg border border-asfalto/30 px-3 py-1.5">Estender</button>
                </form>
              </div>}
              {active && <button disabled={!!busy} onClick={() => { const note = askReason(`Cancelar o pacote de ${p.name}? Check-ins futuros também são cancelados. Não tem volta e não há reembolso automático.\n\nMotivo:`); if (note) run(p.id, async () => { await act(p, { action: "cancelar", note }); return "Pacote cancelado."; }); }}
                className="text-ocupado underline">Cancelar pacote</button>}

              <details><summary className="cursor-pointer font-semibold">Histórico ({p.events.length})</summary>
                <ul className="mt-1 space-y-1">{p.events.map((e, i) => <li key={i}><span className="text-asfalto/60">{fmtDT(e.createdAt)} • {e.actor}</span><br />{describe(e)}</li>)}</ul></details>
            </div>}
          </li>);
      })}</ul>
    </section>
  );
}

function DayAction({ label, button, min, max, busy, onSubmit }: { label: string; button: string; min: string; max: string; busy: boolean; onSubmit: (day: string) => void }) {
  const [day, setDay] = useState(brtDay(new Date()));
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2">
      <label>{label}<input type="date" className={inp + " max-w-44"} min={min} max={max} value={day} onChange={(e) => setDay(e.target.value)} /></label>
      <button disabled={busy || !day} onClick={() => onSubmit(day)} className="rounded-lg border border-asfalto/30 bg-white px-3 py-2">{button}</button>
    </div>
  );
}

type Resident = { key: string; name: string; apartment: string | null; phone: string | null; carBrand: string | null; carModel: string | null; carColor: string | null; plate: string | null };
function NewSale({ plans, onCancel, onDone }: { plans: PackagePlan[]; onCancel: () => void; onDone: (r: { id: string; code: string }) => void }) {
  const today = brtDay(new Date());
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const plan = plans.find((p) => p.id === planId);
  const [f, setF] = useState({ name: "", apartment: "", plate: "", phone: "", carBrand: "", carModel: "", carColor: "", notes: "", price: plan ? (plan.priceCents / 100).toFixed(2) : "", until: plan ? addDays(today, plan.validityDays) : "" });
  const [residents, setResidents] = useState<Resident[]>([]); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { api("/api/admin/residents").then(setResidents).catch(() => {}); }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const pickPlan = (id: string) => { const p = plans.find((x) => x.id === id); setPlanId(id); if (p) setF({ ...f, price: (p.priceCents / 100).toFixed(2), until: addDays(today, p.validityDays) }); };
  const price = cents(f.price);
  const low = !!plan && price < plan.minPriceCents;
  const disc = useMemo(() => (plan && price > 0 && price < plan.priceCents ? plan.priceCents - price : 0), [plan, price]);
  if (!plans.length) return <p className="rounded-lg bg-faixa/20 p-3 text-sm">Nenhum plano à venda. Ative ou crie um em <b>Configurações → Pacotes de usos</b>. <button onClick={onCancel} className="underline">Fechar</button></p>;
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      const r = await api("/api/admin/pacotes", "POST", { planId, priceCents: price, validUntil: f.until || undefined, name: f.name, apartment: f.apartment || null, plate: f.plate || null,
        phone: f.phone || null, carBrand: f.carBrand || null, carModel: f.carModel || null, carColor: f.carColor || null, notes: f.notes || null });
      onDone(r);
    } catch (x) { setErr((x as Error).message); }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="space-y-2 rounded-xl border border-faixa p-3 text-sm">
      <h3 className="font-semibold">Vender pacote</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="col-span-2">Plano<select className={inp} value={planId} onChange={(e) => pickPlan(e.target.value)}>
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name} ({PACKAGE_KIND_LABEL[p.kind].toLowerCase()}, {p.uses} usos) — {brl(p.priceCents)}</option>)}</select></label>
        <label>Preço cobrado (R$)<input type="number" step="0.01" min={0.01} required className={inp} value={f.price} onChange={set("price")} /></label>
        <label>Válido até<input type="date" required min={today} className={inp} value={f.until} onChange={set("until")} /></label>
      </div>
      {plan && <p className={low ? "text-ocupado" : "text-asfalto/70"}>Tabela {brl(plan.priceCents)} • mínimo com desconto {brl(plan.minPriceCents)}{disc ? ` • desconto de ${brl(disc)}` : ""}. O preço cobrado fica gravado e não muda depois.</p>}
      {residents.length > 0 && <label className="block">Morador que já usou (preenche os dados)
        <select className={inp} value="" onChange={(e) => { const r = residents.find((x) => x.key === e.target.value); if (r) setF({ ...f, name: r.name, apartment: r.apartment ?? "", plate: r.plate ?? "", phone: r.phone ?? "", carBrand: r.carBrand ?? "", carModel: r.carModel ?? "", carColor: r.carColor ?? "" }); }}>
          <option value="">— escolher —</option>{residents.map((r) => <option key={r.key} value={r.key}>{r.name}{r.apartment ? ` • Apto ${r.apartment}` : ""}{r.plate ? ` • ${r.plate}` : ""}</option>)}</select></label>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="col-span-2">Nome<input required className={inp} value={f.name} onChange={set("name")} /></label>
        <label>Apartamento<input className={inp} value={f.apartment} onChange={set("apartment")} /></label>
        <label>Placa<input className={inp} maxLength={8} value={f.plate} onChange={(e) => setF({ ...f, plate: e.target.value.toUpperCase() })} /></label>
        <label>WhatsApp<input type="tel" className={inp} maxLength={25} value={f.phone} onChange={set("phone")} /></label>
        <label>Marca<input className={inp} value={f.carBrand} onChange={set("carBrand")} /></label>
        <label>Modelo<input className={inp} value={f.carModel} onChange={set("carModel")} /></label>
        <label>Cor<input className={inp} value={f.carColor} onChange={set("carColor")} /></label>
        <label className="col-span-2 sm:col-span-4">Observação (só você vê)<input className={inp} maxLength={300} value={f.notes} onChange={set("notes")} /></label>
      </div>
      <p className="text-xs text-asfalto/60">Precisa do nome e do apartamento ou da placa. O veículo vai em cada check-in (dá para corrigir no editor da reserva). A venda entra como <b>pagamento pendente</b>: os check-ins só liberam quando você marcar como pago.</p>
      {err && <p role="alert" className="rounded-lg bg-ocupado/10 p-2 text-ocupado">{err}</p>}
      <div className="flex gap-2">
        <button disabled={busy || low || price <= 0 || !f.name || !(f.apartment || f.plate)} className="rounded-lg bg-asfalto px-3 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Salvando…" : "Criar venda"}</button>
        <button type="button" onClick={onCancel} className="px-3 py-2">Cancelar</button>
      </div>
    </form>
  );
}

/** Mensagem pronta e editável; o envio acontece no WhatsApp do admin (api.whatsapp.com/send, como a cobrança de reservas). */
function ChargeBox({ pkg, code, pixKey, onClose }: { pkg: Pkg; code: string | null; pixKey: string; onClose: () => void }) {
  const [text, setText] = useState(() => packageChargeMessage({ name: pkg.name, planName: pkg.planName, uses: pkg.usesTotal, kind: pkg.kind, priceCents: pkg.priceCents,
    validUntil: pkg.validUntil, code, pixKey, pixCode: pkg.pixCode, site: typeof location !== "undefined" ? location.origin : null }));
  return (
    <div className="space-y-2 rounded-xl border border-livre p-3 text-sm">
      <h3 className="font-semibold">Cobrança de {pkg.name} — {pkg.planName}</h3>
      {code && <p className="rounded-lg bg-faixa/20 p-2">Código de acesso: <b className="select-all">{code}</b> — ele <b>não aparece de novo</b>. Já está na mensagem abaixo.</p>}
      <textarea rows={12} className={inp + " font-mono text-xs"} value={text} onChange={(e) => setText(e.target.value)} />
      {!waNumber(pkg.phone) && <p className="text-xs text-asfalto/60">Sem WhatsApp válido na venda: o WhatsApp abre para você escolher o contato.</p>}
      <div className="flex gap-2">
        <button onClick={() => { window.open(waLink(pkg.phone, text), "_blank", "noopener"); api(`/api/admin/pacotes/${pkg.id}`, "POST", { action: "cobranca" }).catch(() => {}); }}
          className="rounded-lg bg-livre px-3 py-2 font-semibold text-white">Abrir no WhatsApp</button>
        <button onClick={onClose} className="px-3 py-2">Fechar</button>
      </div>
    </div>
  );
}
