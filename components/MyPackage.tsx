"use client";
import { useEffect, useState } from "react";
import { brl, withDefaults, type PricingConfig } from "@/lib/pricing";
import { prepareReceipt } from "@/lib/image";
import { addDays, PACKAGE_STATE_LABEL, packageWindow, type PackageState } from "@/lib/packages";
import { brtDay, fmtBR } from "@/lib/time";
import type { PixConfig } from "@/lib/pix";
import PixBox from "./PixBox";

// "Meu pacote": a moradora liga o pacote a este aparelho com o código (uma vez) e marca os dias em que vai usar a vaga.
// Só aparece o que é dela neste aparelho (cookie assinado). Sem login, no mesmo estilo de "Minhas reservas" / "Meu crédito".
type Checkin = { id: string; day: string; start: string; end: string; status: string; canCancel: boolean };
type Pkg = { id: string; planName: string; kind: "pernoite" | "diaria"; usesTotal: number; usesUsed: number; remaining: number; priceCents: number; validUntil: string;
  paymentStatus: string; state: PackageState; receiptCount: number; firstName: string; checkins: Checkin[] };

const dmy = (d: string) => d.split("-").reverse().join("/");
const field = "rounded-lg border border-asfalto/20 bg-white px-3 py-2";
const STATE_CLS: Record<PackageState, string> = { ativo: "bg-livre/15 text-livre", aguardando_pagamento: "bg-faixa/30", esgotado: "bg-asfalto/10", expirado: "bg-ocupado/10 text-ocupado", cancelado: "bg-asfalto/10 text-asfalto/60" };

export default function MyPackage({ onChange }: { onChange?: () => void }) {
  const [list, setList] = useState<Pkg[] | null>(null); const [pix, setPix] = useState<PixConfig | null>(null);
  const [pricing, setPricing] = useState<PricingConfig | null>(null); const [advance, setAdvance] = useState(14);
  const [code, setCode] = useState(""); const [showCode, setShowCode] = useState(false); const [err, setErr] = useState(""); const [busy, setBusy] = useState("");
  const load = () => fetch("/api/pacotes").then((r) => r.json()).then(setList).catch(() => setList([]));
  useEffect(() => {
    load();
    fetch("/api/config").then((r) => r.json()).then((c) => { setPix(c.pix ?? null); setPricing(withDefaults(c.pricing)); setAdvance(c.maximumReservationAdvanceDays ?? 14); }).catch(() => {});
  }, []);

  async function call(key: string, url: string, init: RequestInit) {
    setErr(""); setBusy(key);
    try {
      const r = await fetch(url, init);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Não foi possível concluir. Tente de novo.");
      await load(); onChange?.(); return true;
    } catch (e) { setErr((e as Error).message); return false; } finally { setBusy(""); }
  }
  const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  async function link(e: React.FormEvent) {
    e.preventDefault();
    if (await call("code", "/api/pacotes", json({ code: code.trim() }))) { setCode(""); setShowCode(false); }
  }
  async function upload(id: string, file?: File) {
    if (!file) return;
    setErr(""); setBusy(id);
    try {
      const { blob, name } = await prepareReceipt(file);
      const fd = new FormData(); fd.append("file", blob, name);
      await call(id, `/api/pacotes/${id}/comprovante`, { method: "POST", body: fd });
    } catch (e) { setErr((e as Error).message); setBusy(""); }
  }

  if (list === null) return null;
  const codeForm = (
    <form onSubmit={link} className="mt-2 flex gap-2">
      <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Código do pacote" className={field + " min-w-0 flex-1"} autoComplete="off" />
      <button disabled={busy === "code" || code.trim().length < 8} className="rounded-lg border border-asfalto/20 px-3 py-2 disabled:opacity-50">{busy === "code" ? "Conferindo…" : "Entrar"}</button>
    </form>
  );
  if (!list.length) return (
    <section className="mt-8" aria-label="Meu pacote">
      {showCode ? <><h2 className="text-lg font-semibold">Meu pacote</h2><p className="mt-1 text-sm text-asfalto/70">Digite o código que o responsável mandou. Depois disso este aparelho lembra do pacote.</p>{codeForm}</>
        : <button onClick={() => setShowCode(true)} className="text-sm underline">Tenho um pacote de usos (código)</button>}
      {err && <p role="alert" className="mt-1 text-ocupado">{err}</p>}
    </section>
  );

  return (
    <section className="mt-8 space-y-3" aria-label="Meu pacote">
      <h2 className="text-lg font-semibold">Meu pacote</h2>
      {list.map((p) => <Card key={p.id} p={p} pix={pix} pricing={pricing} advance={advance} busy={busy} upload={upload}
        checkin={(day) => call(p.id, `/api/pacotes/${p.id}/checkin`, json({ day }))}
        cancel={(c) => confirm(`Cancelar o check-in de ${dmy(c.day)}? O uso volta para o seu pacote.`) && call(c.id, `/api/pacotes/${p.id}/checkin/${c.id}`, { method: "DELETE" })} />)}
      {err && <p role="alert" className="rounded-lg bg-ocupado/10 p-3 text-ocupado">{err}</p>}
      {showCode ? codeForm : <button onClick={() => setShowCode(true)} className="text-sm underline">Tenho outro código de pacote</button>}
    </section>
  );
}

function Card({ p, pix, pricing, advance, busy, upload, checkin, cancel }: { p: Pkg; pix: PixConfig | null; pricing: PricingConfig | null; advance: number; busy: string;
  upload: (id: string, f?: File) => void; checkin: (day: string) => Promise<boolean>; cancel: (c: Checkin) => void }) {
  const today = brtDay(new Date());
  const max = [p.validUntil, addDays(today, advance)].sort()[0];
  const [day, setDay] = useState(today);
  const win = pricing && /^\d{4}-\d{2}-\d{2}$/.test(day) ? packageWindow(p.kind, day, pricing) : null;
  const active = p.checkins.filter((c) => c.status !== "cancelada");
  const kind = p.kind === "pernoite" ? "pernoite" : "diária";
  return (
    <div className="rounded-xl bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <b className="mr-auto text-base">{p.planName}{p.firstName ? ` • ${p.firstName}` : ""}</b>
        <span className={`rounded-full px-2.5 py-0.5 text-sm ${STATE_CLS[p.state]}`}>{PACKAGE_STATE_LABEL[p.state]}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span><b className={`text-3xl ${p.remaining > 0 ? "text-livre" : ""}`}>{p.remaining}</b> de {p.usesTotal} usos restantes</span>
        <span className="text-sm text-asfalto/70">válido até {dmy(p.validUntil)}</span>
      </div>

      {p.state === "aguardando_pagamento" && <>
        <PixBox pix={pix} totalCents={p.priceCents} />
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          <span className="text-asfalto/70">{p.receiptCount ? `${p.receiptCount} comprovante${p.receiptCount > 1 ? "s" : ""} enviado${p.receiptCount > 1 ? "s" : ""} — aguardando confirmação` : "Depois de pagar, envie o comprovante."}</span>
          {p.receiptCount < 3 && <label className="cursor-pointer underline">{busy === p.id ? "Enviando…" : "Enviar comprovante"}
            <input type="file" accept="image/*,application/pdf" hidden disabled={!!busy} onChange={(e) => { upload(p.id, e.target.files?.[0]); e.target.value = ""; }} /></label>}
        </div>
        <p className="mt-2 text-sm text-asfalto/70">Os check-ins liberam quando o responsável confirmar o pagamento.</p>
      </>}

      {p.state === "ativo" && (
        <div className="mt-3 rounded-lg bg-concreto p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">Dia em que vou usar<input type="date" className={field + " mt-1 block"} min={addDays(today, -1)} max={max} value={day} onChange={(e) => setDay(e.target.value)} /></label>
            <button disabled={!!busy || !day} onClick={async () => { if (await checkin(day)) setDay(today); }} className="rounded-lg bg-faixa px-4 py-2 font-semibold disabled:opacity-50">{busy === p.id ? "Marcando…" : "Fazer check-in"}</button>
          </div>
          {win && <p className="mt-2 text-sm text-asfalto/80">{kind[0].toUpperCase() + kind.slice(1)}: entrada a partir de <b>{fmtBR(win.start)}</b>, saída até <b>{fmtBR(win.end)}</b>. Passou do horário de saída, o responsável cobra à parte.</p>}
          <p className="mt-1 text-xs text-asfalto/60">Gasta 1 uso por {kind}. Dia bloqueado ou vaga ocupada não aceita e não gasta uso. Dá para cancelar um check-in que ainda não começou.</p>
        </div>
      )}

      {active.length > 0 && <details className="mt-3 text-sm" open={active.some((c) => c.canCancel)}>
        <summary className="cursor-pointer font-semibold">Meus check-ins ({active.length})</summary>
        <ul className="mt-1 space-y-1">{p.checkins.map((c) => (
          <li key={c.id} className={`flex flex-wrap items-center gap-2 ${c.status === "cancelada" ? "text-asfalto/50 line-through" : ""}`}>
            <span className="mr-auto">{dmy(c.day)} • {fmtBR(c.start)} → {fmtBR(c.end)}</span>
            {c.canCancel && <button disabled={!!busy} onClick={() => cancel(c)} className="text-ocupado underline">Cancelar</button>}
          </li>))}</ul>
      </details>}
    </div>
  );
}
