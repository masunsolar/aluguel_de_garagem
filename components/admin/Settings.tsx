"use client";
import { useEffect, useState } from "react";
import { api, fmtDT } from "@/lib/client";
import { TIME_STEPS } from "@/lib/timeslots";
import { CHARGE_PLACEHOLDERS, DEFAULT_CHARGE_TEMPLATE, chargeMessage } from "@/lib/whatsapp";

// Exemplo só para a prévia da mensagem (não é gravado)
const SAMPLE = [{ start_at: "2026-10-18T21:00:00Z", end_at: "2026-10-19T12:00:00Z", total_cents: 1500 }, { start_at: "2026-10-20T09:00:00Z", end_at: "2026-10-20T21:00:00Z", total_cents: 4000, fee_cents: 1000 }];

const input = "mt-1 block w-28 rounded-lg border border-asfalto/20 bg-white px-3 py-2";
export default function Settings({ onSaved, initial }: { onSaved?: () => void; initial?: any } = {}) {
  const [s, setS] = useState<any>(initial ?? null); const [msg, setMsg] = useState(""); const [saving, setSaving] = useState(false);
  useEffect(() => { if (!initial) api("/api/admin/settings").then(setS).catch((e) => setMsg(e.message)); }, []); // eslint-disable-line
  if (!s) return (
    <div className="space-y-3 rounded-2xl bg-white p-4" aria-busy="true" aria-live="polite">
      {msg ? <p role="alert" className="text-ocupado">{msg}</p> : <>
        <p className="text-asfalto/60">Carregando configurações…</p>
        <div className="flex flex-wrap gap-3">{Array.from({ length: 6 }, (_, i) => <div key={i} className="h-16 w-28 animate-pulse rounded-lg bg-concreto" />)}</div>
        <div className="h-24 animate-pulse rounded-lg bg-concreto" />
      </>}
    </div>
  );
  const num = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, pricing: { ...s.pricing, [k]: Number(e.target.value) } });
  const setPix = (k: string, v: string) => setS({ ...s, pix: { ...(s.pix ?? { key: "", name: "", city: "" }), [k]: v } });
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const tpl = (s.chargeTemplate ?? "").trim();
    const body = { ...s, chargeTemplate: tpl === DEFAULT_CHARGE_TEMPLATE ? "" : tpl }; // igual ao padrão = segue o padrão
    setSaving(true); setMsg("");
    try { await api("/api/admin/settings", "PUT", body); setMsg("Configurações salvas."); onSaved?.(); } catch (x) { setMsg((x as Error).message); }
    setSaving(false);
  }
  return (
    <form onSubmit={save} className="flex flex-wrap items-end gap-3 rounded-2xl bg-white p-4">
      <label>Antecedência máx. (dias)<input type="number" min={1} max={60} className={input} value={s.maximumReservationAdvanceDays} onChange={(e) => setS({ ...s, maximumReservationAdvanceDays: Number(e.target.value) })} /></label>
      <label>Bloquear com mais de (pendências)<input type="number" min={0} max={50} className={input} value={s.maxUnpaidReservations ?? ""} placeholder="desligado" onChange={(e) => setS({ ...s, maxUnpaidReservations: e.target.value === "" ? null : Number(e.target.value) })} /></label>
      <label>Horários de quantos em quantos min<select className={input} value={s.timeStepMinutes ?? 30} onChange={(e) => setS({ ...s, timeStepMinutes: Number(e.target.value) })}>
        {TIME_STEPS.map((n) => <option key={n} value={n}>{n} min</option>)}
      </select></label>
      <label>Taxa por estacionar sem agendar (R$)<input type="number" step="0.01" min={0} className={input} value={s.noBookingFee ?? 10} onChange={(e) => setS({ ...s, noBookingFee: Number(e.target.value) })} /></label>
      <p className="w-full text-xs text-asfalto/60">Quem tem mais pendências que isso não consegue fazer novas reservas. A pessoa é reconhecida pelo <b>nome, placa ou apartamento</b> (qualquer um que bater), então trocar de celular ou digitar outro apartamento não escapa. Contam só reservas já usadas, não pagas e sem comprovante enviado. 1 = bloqueia a partir da 2ª; 0 = bloqueia com qualquer pendência; vazio = desligado. Reservas manuais suas não são bloqueadas. A taxa é a sugerida ao registrar "Estacionou sem agendar"; dá para mudar em cada registro.</p>
      <label>Custo mensal da garagem (R$)<input type="number" step="0.01" min={0} className={input} value={s.monthlyCost ?? 200} onChange={(e) => setS({ ...s, monthlyCost: Number(e.target.value) })} /></label>
      <p className="w-full text-xs text-asfalto/60">Usado só no resumo do mês para mostrar quanto sobra depois de pagar a garagem.</p>
      <label className="w-full">Nome da garagem<input className="mt-1 block w-full max-w-sm rounded-lg border border-asfalto/20 px-3 py-2" value={s.garageName} onChange={(e) => setS({ ...s, garageName: e.target.value })} /></label>
      <label>Dia ou noite (R$)<input type="number" step="0.01" min={0} className={input} value={s.pricing.dayPrice} onChange={(e) => setS({ ...s, pricing: { ...s.pricing, dayPrice: Number(e.target.value), nightPrice: Number(e.target.value) } })} /></label>
      {([["dayStartHour", "Dia começa (h)"], ["nightStartHour", "Noite começa (h)"]] as const).map(([k, l]) => (
        <label key={k}>{l}<input type="number" step="0.01" className={input} value={s.pricing[k]} onChange={num(k)} /></label>
      ))}
      <fieldset className="w-full rounded-lg border border-asfalto/15 p-3">
        <legend className="px-1 text-sm">Pacotes com desconto (vazio = desligado)</legend>
        <div className="flex flex-wrap gap-3">
          {([["fullDayPrice", "Diária completa (R$)"], ["weekendPrice", "Fim de semana (R$)"], ["weekPrice", "Semana (R$)"], ["fortnightPrice", "15 dias (R$)"]] as const).map(([k, l]) => (
            <label key={k}>{l}<input type="number" step="0.01" min={0} className={input} value={s.pricing[k] ?? ""} placeholder="desligado"
              onChange={(e) => setS({ ...s, pricing: { ...s.pricing, [k]: e.target.value === "" ? null : Number(e.target.value) } })} /></label>
          ))}
        </div>
        <p className="mt-2 text-xs text-asfalto/60">Diária = um dia + a noite seguinte até o check-out. Fim de semana = da noite de sexta até o check-out de segunda. Semana = 7 dias corridos. 15 dias = metade de um mês (15 dias corridos). O sistema sempre cobra a combinação mais barata (avulsos ou pacotes), então um pacote mais caro que a soma das diárias nunca é usado.</p>
      </fieldset>
      <label>Check-out até<input type="time" className={input} value={s.pricing.checkoutTime ?? "10:30"} onChange={(e) => setS({ ...s, pricing: { ...s.pricing, checkoutTime: e.target.value } })} /></label>
      <p className="w-full text-xs text-asfalto/60">Quem pernoita e sai até o check-out não paga a manhã. O dia continua começando no horário acima. Para desligar, use o mesmo horário do início do dia.</p>
      <Plans plans={s.packagePlans ?? []} onChange={(packagePlans) => setS({ ...s, packagePlans })} />
      <fieldset className="w-full rounded-lg border border-asfalto/15 p-3">
        <legend className="px-1 text-sm">PIX para pagamento (vizinhos veem esta chave)</legend>
        <div className="flex flex-wrap gap-3">
          <label className="w-full max-w-sm">Chave PIX<input className="mt-1 block w-full rounded-lg border border-asfalto/20 px-3 py-2" maxLength={77} value={s.pix?.key ?? ""} onChange={(e) => setPix("key", e.target.value)} placeholder="CPF, e-mail, telefone (+55...) ou chave aleatória" /></label>
          <label>Nome do recebedor<input className="mt-1 block w-56 rounded-lg border border-asfalto/20 px-3 py-2" maxLength={25} value={s.pix?.name ?? ""} onChange={(e) => setPix("name", e.target.value)} /></label>
          <label>Cidade<input className="mt-1 block w-40 rounded-lg border border-asfalto/20 px-3 py-2" maxLength={15} value={s.pix?.city ?? ""} onChange={(e) => setPix("city", e.target.value)} /></label>
        </div>
        <p className="mt-2 text-xs text-asfalto/60">Com nome e cidade preenchidos, o vizinho também recebe o "copia e cola" com o valor da reserva. Deixe a chave vazia para não exibir PIX.</p>
      </fieldset>
      <fieldset className="w-full rounded-lg border border-asfalto/15 p-3">
        <legend className="px-1 text-sm">Mensagem de cobrança (botão "Cobrar no WhatsApp")</legend>
        <div className="grid gap-3 lg:grid-cols-2">
          <label className="block">Texto
            <textarea rows={10} maxLength={1500} className="mt-1 block w-full rounded-lg border border-asfalto/20 px-3 py-2 font-mono text-sm" value={s.chargeTemplate || DEFAULT_CHARGE_TEMPLATE} onChange={(e) => setS({ ...s, chargeTemplate: e.target.value })} />
          </label>
          <div>
            <div>Prévia (exemplo)</div>
            <pre className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-concreto p-3 font-sans text-sm">{chargeMessage("Karina Silva", SAMPLE, s.pix?.key, s.chargeTemplate)}</pre>
          </div>
        </div>
        <ul className="mt-2 space-y-0.5 text-xs text-asfalto/70">
          {Object.entries(CHARGE_PLACEHOLDERS).map(([k, v]) => <li key={k}><code className="rounded bg-concreto px-1">{k}</code> {v}</li>)}
        </ul>
        <button type="button" onClick={() => setS({ ...s, chargeTemplate: "" })} className="mt-2 text-sm underline">Restaurar texto padrão</button>
        <p className="mt-1 text-xs text-asfalto/60">Você ainda pode ajustar a mensagem no WhatsApp antes de enviar.</p>
      </fieldset>
      <button disabled={saving} className="rounded-lg bg-asfalto px-4 py-2.5 text-white disabled:cursor-wait disabled:opacity-60">{saving ? "Salvando…" : "Salvar"}</button>
      {msg && <span role="status">{msg}</span>}
      {s.history?.length > 0 && <details className="w-full text-sm"><summary className="cursor-pointer">Histórico de alterações</summary><ul className="mt-1 space-y-1">{s.history.map((h: any, i: number) => <li key={i}>{fmtDT(h.created_at)} — {({ pricing: "preços/check-out", pix: "PIX", booking: "reservas/horários", charge_template: "mensagem de cobrança", finance: "custo mensal", fees: "taxa sem agendamento", package_plans: "planos de pacote" } as Record<string, string>)[h.details.chave] ?? "nome"}: {h.details.chave === "package_plans" ? "alterados" : <>{JSON.stringify(h.details.de)} → {JSON.stringify(h.details.para)}</>}</li>)}</ul></details>}
    </form>
  );
}

// Planos de pacote de usos (ex.: 30 pernoites). Mudar um plano só vale para vendas NOVAS: cada venda guarda a própria foto.
type Plan = { id: string; name: string; kind: "pernoite" | "diaria"; uses: number; priceCents: number; minPriceCents: number; validityDays: number; active: boolean };
const reais = (c: number) => (c / 100).toFixed(2);
const toCents = (v: string) => Math.round(Number(v) * 100) || 0;
function Plans({ plans, onChange }: { plans: Plan[]; onChange: (p: Plan[]) => void }) {
  const set = (i: number, patch: Partial<Plan>) => onChange(plans.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const small = "mt-1 block w-24 rounded-lg border border-asfalto/20 bg-white px-2 py-1.5";
  return (
    <fieldset className="w-full rounded-lg border border-asfalto/15 p-3">
      <legend className="px-1 text-sm">Pacotes de usos (vendidos por você no painel Pacotes)</legend>
      <div className="space-y-2">{plans.map((p, i) => (
        <div key={p.id} className={`flex flex-wrap items-end gap-2 rounded-lg p-2 ${p.active ? "bg-concreto" : "bg-concreto/50 opacity-70"}`}>
          <label className="text-sm">Nome<input className={small + " w-36"} maxLength={60} value={p.name} onChange={(e) => set(i, { name: e.target.value })} /></label>
          <label className="text-sm">Tipo<select className={small + " w-32"} value={p.kind} onChange={(e) => set(i, { kind: e.target.value as Plan["kind"] })}>
            <option value="pernoite">pernoite</option><option value="diaria">diária</option></select></label>
          <label className="text-sm">Usos<input type="number" min={1} max={365} className={small + " w-20"} value={p.uses} onChange={(e) => set(i, { uses: Number(e.target.value) })} /></label>
          <label className="text-sm">Preço (R$)<input type="number" step="0.01" min={1} className={small} value={reais(p.priceCents)} onChange={(e) => set(i, { priceCents: toCents(e.target.value) })} /></label>
          <label className="text-sm">Mínimo c/ desconto (R$)<input type="number" step="0.01" min={1} className={small} value={reais(p.minPriceCents)} onChange={(e) => set(i, { minPriceCents: toCents(e.target.value) })} /></label>
          <label className="text-sm">Validade (dias)<input type="number" min={1} max={365} className={small + " w-20"} value={p.validityDays} onChange={(e) => set(i, { validityDays: Number(e.target.value) })} /></label>
          <label className="flex items-center gap-1 pb-2 text-sm"><input type="checkbox" checked={p.active} onChange={(e) => set(i, { active: e.target.checked })} /> à venda</label>
        </div>))}</div>
      <button type="button" className="mt-2 text-sm underline" onClick={() => onChange([...plans, { id: `plano-${Date.now().toString(36)}`, name: "Novo plano", kind: "pernoite", uses: 10, priceCents: 10000, minPriceCents: 10000, validityDays: 30, active: false }])}>+ Adicionar plano</button>
      <p className="mt-2 text-xs text-asfalto/60">Pernoite = do início da noite até o check-out do dia seguinte. Diária = do início do dia até o check-out do dia seguinte (horários acima). Fim de semana e feriado valem igual. Mudar um plano não muda vendas já feitas (cada venda guarda o preço cobrado e o plano daquele dia). Para tirar um plano de venda, desmarque “à venda”.</p>
    </fieldset>
  );
}
