// PACOTES DE USOS — regras puras (rodam no servidor, no navegador e nos testes). Nada de banco aqui.
// Um pacote = N usos que não precisam ser em dias seguidos. Cada uso ocupa a "janela" do plano:
//  - pernoite: do início da noite (nightStartHour) até o check-out (checkoutTime) do dia seguinte
//  - diária:   do início do dia  (dayStartHour)   até o check-out (checkoutTime) do dia seguinte
// Os horários vêm SEMPRE das configurações de preço atuais (nada fixo no código). Fim de semana e feriado: sem restrição.
import { brtToDate } from "./time";

export type PackageKind = "pernoite" | "diaria";
export const PACKAGE_KIND_LABEL: Record<PackageKind, string> = { pernoite: "Pernoite", diaria: "Diária" };

/** Plano à venda (guardado em settings.package_plans). Preços em centavos. */
export type PackagePlan = {
  id: string; name: string; kind: PackageKind; uses: number;
  priceCents: number;     // preço de tabela
  minPriceCents: number;  // menor preço aceito na venda (o desconto máximo)
  validityDays: number;   // validade sugerida a partir do dia da venda
  active: boolean;        // inativo = não aparece para novas vendas (as já feitas continuam valendo)
};
export const DEFAULT_PACKAGE_PLANS: PackagePlan[] = [
  { id: "pernoites-30", name: "30 pernoites", kind: "pernoite", uses: 30, priceCents: 30000, minPriceCents: 27000, validityDays: 60, active: true },
  { id: "diarias-30", name: "30 diárias", kind: "diaria", uses: 30, priceCents: 55000, minPriceCents: 50000, validityDays: 60, active: true },
];

type Hours = { dayStartHour: number; nightStartHour: number; checkoutTime: string };
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (h: number) => { const m = Math.round(h * 60); return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
/** "2026-12-31" + n dias (calendário, sem fuso). */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(+brtToDate(v, "12:00"));

/** Janela de um uso no dia `day` (horário de Brasília), com os horários atuais das configurações. */
export function packageWindow(kind: PackageKind, day: string, p: Hours): { start: Date; end: Date } {
  return { start: brtToDate(day, hhmm(kind === "pernoite" ? p.nightStartHour : p.dayStartHour)), end: brtToDate(addDays(day, 1), p.checkoutTime) };
}

/**
 * Se a janela encostar em outra reserva da PRÓPRIA pessoa (ex.: diárias seguidas: a de hoje vai até 10:30 de amanhã e a
 * de amanhã começaria às 06:00), a janela começa quando a anterior termina (e termina quando a seguinte começa), para o
 * banco não recusar por sobreposição. null = as reservas da pessoa já cobrem a janela inteira.
 */
export function trimWindow(w: { start: Date; end: Date }, own: { start: Date; end: Date }[]): { start: Date; end: Date } | null {
  let s = +w.start, e = +w.end;
  for (const o of own) {
    if (+o.end <= s || +o.start >= e) continue; // não encosta
    if (+o.start <= s) s = Math.max(s, +o.end); else e = Math.min(e, +o.start);
  }
  return e > s ? { start: new Date(s), end: new Date(e) } : null;
}

/** Situação EXIBIDA do pacote. Calculada na leitura (sem cron), como lib/status.ts: nada é gravado quando o relógio avança. */
export type PackageState = "cancelado" | "expirado" | "aguardando_pagamento" | "esgotado" | "ativo";
export const PACKAGE_STATE_LABEL: Record<PackageState, string> = {
  cancelado: "Cancelado", expirado: "Vencido", aguardando_pagamento: "Aguardando pagamento", esgotado: "Usos esgotados", ativo: "Ativo",
};
export function packageState(p: { status: string; paymentStatus: string; validUntil: string; remaining: number }, today: string): PackageState {
  if (p.status === "cancelado") return "cancelado";
  if (today > p.validUntil) return "expirado";
  if (p.paymentStatus !== "pago") return "aguardando_pagamento";
  if (p.remaining <= 0) return "esgotado";
  return "ativo";
}

/** Gravado em reservations.price_breakdown do check-in: "uso N de M do pacote X". */
export type PackageUseInfo = { n: number; of: number; plan: string; kind: PackageKind; day: string };
