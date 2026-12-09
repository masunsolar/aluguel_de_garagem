"use client";
import { useCallback, useEffect, useState } from "react";
import Editor, { type Mode } from "@/components/admin/Editor";
import Settings from "@/components/admin/Settings";
import Agenda from "@/components/admin/Agenda";
import Credits from "@/components/admin/Credits";
import Packages from "@/components/admin/Packages";
import type { PackageMoney } from "@/lib/summary";
import { MonthSummary, REVENUE, Today } from "@/components/admin/Summary";
import { api, fmtDT } from "@/lib/client";
import { brl } from "@/lib/pricing";
import { effectiveStatus } from "@/lib/status";

const BADGE: Record<string, string> = { confirmada: "bg-livre/15 text-livre", em_andamento: "bg-livre/15 text-livre", pendente: "bg-faixa/30", irregular: "bg-ocupado/15 text-ocupado", cancelada: "bg-asfalto/10 text-asfalto/60", finalizada: "bg-asfalto/10", bloqueada: "bg-asfalto text-white" };
const sel = "rounded-lg border border-asfalto/20 bg-white px-3 py-2";

export default function Painel() {
  const [rows, setRows] = useState<any[] | null>(null); const [loadErr, setLoadErr] = useState("");
  const [mode, setMode] = useState<Mode | null>(null);
  const [view, setView] = useState("todas"); const [pay, setPay] = useState("todos"); const [q, setQ] = useState("");
  const [monthlyCost, setMonthlyCost] = useState(200); const [settings, setSettings] = useState<any>(null); const [leaving, setLeaving] = useState(false);
  const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [cfg, setCfg] = useState(false);
  const [credOpen, setCredOpen] = useState(false); const [credPending, setCredPending] = useState(0); // pedidos de crédito aguardando
  const [credLots, setCredLots] = useState<{ createdAt: string; remainingCents: number }[]>([]); // créditos aprovados ainda não usados (resumo do mês)
  const loadCred = useCallback(() => api("/api/admin/creditos").then((c) => {
    setCredPending(c.requests.filter((r: any) => r.status === "pendente").length);
    setCredLots(c.people.flatMap((p: any) => p.lots));
  }).catch(() => {}), []);
  useEffect(() => { loadCred(); }, [loadCred]);
  const [pkOpen, setPkOpen] = useState(false); const [pkMoney, setPkMoney] = useState<PackageMoney[]>([]); // pacotes de usos (resumo do mês)
  const loadPk = useCallback(() => api("/api/admin/pacotes").then((x) => setPkMoney(x.packages)).catch(() => {}), []);
  useEffect(() => { loadPk(); }, [loadPk]);
  const pkPending = pkMoney.filter((p) => p.paymentStatus !== "pago" && p.status !== "cancelado").length;
  const load = useCallback(() => api("/api/admin/reservations").then((r) => { setRows(r); setLoadErr(""); }).catch((e) => setLoadErr(e.message)), []);
  const loadCost = useCallback(() => api("/api/admin/settings").then((c) => { setSettings(c); setMonthlyCost(c.monthlyCost ?? 200); }).catch(() => {}), []);
  useEffect(() => { load(); loadCost(); }, [load, loadCost]);

  const now = new Date().toISOString();
  const list = (rows ?? []).filter((r) =>
    (view === "todas" || (view === "futuras" ? new Date(r.end_at).toISOString() >= now : new Date(r.end_at).toISOString() < now)) &&
    (pay === "todos" || (REVENUE.includes(r.status) && r.payment_status !== "pago")) && // "só pendentes": a pagar, sem cancelada/bloqueio
    (!from || new Date(r.start_at).toISOString() >= new Date(from + "T00:00:00-03:00").toISOString()) &&
    (!to || new Date(r.start_at).toISOString() <= new Date(to + "T23:59:59-03:00").toISOString()) &&
    (!q || [r.name, r.apartment, r.plate, r.car_model, r.phone].join(" ").toLowerCase().includes(q.toLowerCase())));
  const valid = list.filter((r) => ["pendente", "confirmada", "em_andamento", "finalizada", "irregular"].includes(r.status));
  // crédito já abatido numa reserva pendente é dinheiro que já entrou: conta em "recebido", não em "a receber"
  const received = valid.reduce((s, r) => s + (r.payment_status === "pago" ? r.total_cents : r.credit_cents ?? 0), 0);
  const toReceive = valid.filter((r) => r.payment_status !== "pago").reduce((s, r) => s + r.total_cents - (r.credit_cents ?? 0), 0);

  return (
    <main className="mx-auto max-w-5xl space-y-5 px-4 py-8">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-2xl font-bold">Controle da garagem</h1>
        <button onClick={() => setMode({ kind: "manual" })} className="rounded-lg bg-faixa px-4 py-2.5 font-semibold">+ Nova reserva manual</button>
        <button onClick={() => setMode({ kind: "sem_agenda" })} className="rounded-lg border border-ocupado px-4 py-2.5 text-ocupado">Estacionou sem agendar</button>
        <button onClick={() => setMode({ kind: "bloqueio" })} className="rounded-lg border border-asfalto/30 px-4 py-2.5">Bloquear garagem</button>
        <details className="relative">
          <summary className="cursor-pointer list-none rounded-lg border border-asfalto/30 px-4 py-2.5">Baixar backup</summary>
          <div className="absolute right-0 z-10 mt-1 w-64 space-y-1 rounded-xl bg-white p-2 text-sm shadow-lg">
            <a href="/api/admin/export" className="block rounded-lg px-3 py-2 hover:bg-concreto">Completo (.json)<br /><span className="text-xs text-asfalto/60">reservas, histórico e configurações</span></a>
            <a href="/api/admin/export?format=csv" className="block rounded-lg px-3 py-2 hover:bg-concreto">Planilha (.csv)<br /><span className="text-xs text-asfalto/60">só as reservas, abre no Excel</span></a>
          </div>
        </details>
        <button onClick={() => setCredOpen(!credOpen)} className={`rounded-lg border px-4 py-2.5 ${credPending ? "border-faixa bg-faixa/20 font-semibold" : "border-asfalto/30"}`}>
          Créditos{credPending > 0 && <span className="ml-1 rounded-full bg-faixa px-2 py-0.5 text-sm">{credPending}</span>}</button>
        <button onClick={() => setPkOpen(!pkOpen)} aria-expanded={pkOpen} className={`rounded-lg border px-4 py-2.5 ${pkPending ? "border-faixa bg-faixa/20 font-semibold" : "border-asfalto/30"}`}
          title={pkPending ? "Pacotes aguardando pagamento" : undefined}>Pacotes{pkPending > 0 && <span className="ml-1 rounded-full bg-faixa px-2 py-0.5 text-sm">{pkPending}</span>}</button>
        <button onClick={() => setCfg(!cfg)} aria-expanded={cfg} className="rounded-lg border border-asfalto/30 px-4 py-2.5">Configurações</button>
        <button disabled={leaving} onClick={async () => { setLeaving(true); try { await api("/api/admin/login", "DELETE"); location.href = "/admin/login"; } catch { setLeaving(false); } }} className="px-3 py-2.5 underline disabled:cursor-wait disabled:opacity-60">{leaving ? "Saindo…" : "Sair"}</button>
      </header>
      {cfg && <Settings key={settings ? "ok" : "wait"} initial={settings} onSaved={loadCost} />}
      {credOpen && <Credits onChanged={() => { load(); loadCred(); }} />}
      {pkOpen && <Packages onChanged={() => { load(); loadPk(); }} />}
      {rows && <Today rows={rows} onOpen={(id) => setMode({ id })} />}
      {rows && <MonthSummary rows={rows} monthlyCost={monthlyCost} credits={credLots} packages={pkMoney} />}
      {rows && <Agenda rows={rows} onOpen={(id) => setMode({ id })} />}

      <section className="flex flex-wrap items-end gap-3 rounded-2xl bg-white p-4">
        <select className={sel} value={view} onChange={(e) => setView(e.target.value)} aria-label="Período"><option value="todas">Todas</option><option value="futuras">Futuras e atuais</option><option value="anteriores">Anteriores</option></select>
        <select className={sel} value={pay} onChange={(e) => setPay(e.target.value)} aria-label="Pagamento"><option value="todos">Todos os pagamentos</option><option value="pendentes">Só pendentes</option></select>
        <input className={sel} placeholder="Buscar nome, apto, placa…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="text-sm">De<input className={sel + " block"} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-sm">Até<input className={sel + " block"} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <div className="ml-auto flex gap-5 text-right">
          <div><div className="text-sm text-asfalto/70">Recebido (filtro atual)</div><div className="text-2xl font-bold text-livre">{brl(received)}</div></div>
          <div><div className="text-sm text-asfalto/70">A receber</div><div className="text-2xl font-bold">{brl(toReceive)}</div></div>
        </div>
      </section>

      <section className="space-y-3">
        {loadErr && <p role="alert" className="rounded-lg bg-ocupado/10 p-3 text-ocupado">{loadErr} <button onClick={load} className="underline">Tentar de novo</button></p>}
        {rows === null && !loadErr && <p className="animate-pulse text-asfalto/60">Carregando…</p>}
        {rows && list.length === 0 && <p className="text-asfalto/60">Nada por aqui com esses filtros.</p>}
        {list.map((r) => (
          <button key={r.id} onClick={() => setMode({ id: r.id })} className="flex w-full flex-wrap items-center gap-3 rounded-2xl bg-white p-4 text-left">
            <div className="min-w-56 flex-1">
              <div className="font-semibold">{r.status === "bloqueada" ? "Horário bloqueado" : r.name ?? "Sem identificação"} {r.apartment && <span className="font-normal text-asfalto/60">• Apto {r.apartment}</span>}</div>
              <div className="text-sm text-asfalto/70">{[r.car_brand, r.car_model, r.car_color, r.plate].filter(Boolean).join(" • ")}</div>
              <div className="text-sm">{fmtDT(r.start_at)} → {fmtDT(r.end_at)}</div>
              {r.notes && <div className="text-sm italic text-asfalto/60">{r.notes}</div>}
            </div>
            {r.photo_count > 0 && <span className="text-sm text-asfalto/60">📷 {r.photo_count}</span>}
            {r.status === "cancelada" && <span className="rounded-full bg-asfalto/10 px-3 py-1 text-sm text-asfalto/60">sem cobrança</span>}
            {r.package_id && <span className="rounded-full bg-livre/15 px-3 py-1 text-sm text-livre">pacote{r.price_breakdown?.packageUse ? ` • uso ${r.price_breakdown.packageUse.n}/${r.price_breakdown.packageUse.of}` : ""}</span>}
            {!["bloqueada", "cancelada"].includes(r.status) && !r.package_id && <span className={`rounded-full px-3 py-1 text-sm ${r.payment_status === "pago" ? "bg-livre/15 text-livre" : r.receipt_count > 0 ? "bg-faixa/40" : "bg-faixa/20"}`}>
              {r.payment_status === "pago" ? "pago" : r.receipt_count > 0 ? "🧾 comprovante a conferir" : r.credit_cents > 0 ? `pago em parte • falta ${brl(r.total_cents - r.credit_cents)}` : "pagamento pendente"}</span>}
            {r.source === "admin" && <span className="text-sm text-asfalto/60">manual</span>}
            <span className="font-semibold">{brl(r.total_cents)}{r.fee_cents > 0 && <span className="block text-xs font-normal text-ocupado">inclui taxa {brl(r.fee_cents)}</span>}</span>
            <span title={effectiveStatus(r) !== r.status ? `Gravado: ${r.status}. Exibido pelo horário (automático).` : undefined} className={`rounded-full px-3 py-1 text-sm ${BADGE[effectiveStatus(r)]}`}>{effectiveStatus(r).replace("_", " ")}</span>
          </button>
        ))}
      </section>
      {mode && <Editor key={mode.id ?? mode.kind} mode={mode} onClose={() => setMode(null)} onSaved={() => { setMode(null); load(); loadCred(); loadPk(); }} onOpen={(id) => setMode({ id })} />}
    </main>
  );
}
