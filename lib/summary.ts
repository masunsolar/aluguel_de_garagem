// Contas do "Resumo do mês" do painel. Funções puras e SEM imports: rodam no navegador e direto no Node (testes).
// A reserva entra no mês em que começa. O pacote de usos entra UMA vez: pago → no mês do pagamento (paid_at);
// pendente → "a receber" no mês da venda. Os check-ins do pacote são reservas de R$ 0, então não somam de novo.

/** Reservas que contam como receita (a vaga foi ou será usada). Cancelada e bloqueio não entram. */
export const REVENUE = ["pendente", "confirmada", "em_andamento", "finalizada", "irregular"];

const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" });
/** "2026-10" no horário de Brasília. */
export const brtMonth = (iso: string | Date) => fmt.format(new Date(iso)).slice(0, 7);

type Res = { status: string; start_at: string; end_at: string; total_cents: number; payment_status: string; credit_cents?: number | null };
type Credit = { createdAt: string; remainingCents: number };
export type PackageMoney = { priceCents: number; paymentStatus: string; paidAt: string | null; status: string; createdAt: string };

export function monthTotals(m: string, rows: Res[], credits: Credit[] = [], packages: PackageMoney[] = []) {
  const list = rows.filter((r) => REVENUE.includes(r.status) && brtMonth(r.start_at) === m);
  // crédito já abatido numa reserva ainda pendente conta como recebido
  const reservationsReceived = list.reduce((t, r) => t + (r.payment_status === "pago" ? r.total_cents : r.credit_cents ?? 0), 0);
  const reservationsPending = list.filter((r) => r.payment_status !== "pago").reduce((t, r) => t + r.total_cents - (r.credit_cents ?? 0), 0);
  const credit = credits.filter((c) => brtMonth(c.createdAt) === m).reduce((t, c) => t + c.remainingCents, 0);
  // Pacote pago conta mesmo se cancelado depois (o dinheiro entrou; reembolso não é automático). Pendente cancelado não conta.
  const packagesReceived = packages.filter((p) => p.paymentStatus === "pago" && p.paidAt && brtMonth(p.paidAt) === m).reduce((t, p) => t + p.priceCents, 0);
  const packagesPending = packages.filter((p) => p.paymentStatus !== "pago" && p.status !== "cancelado" && brtMonth(p.createdAt) === m).reduce((t, p) => t + p.priceCents, 0);
  return { list, received: reservationsReceived + packagesReceived, pending: reservationsPending + packagesPending, credit, packagesReceived, packagesPending };
}
