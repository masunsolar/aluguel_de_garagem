import { Fragment } from "react";
import { PACKAGE_LABEL, brl, summarize, type PriceBreakdown as Breakdown } from "@/lib/pricing";
import { PACKAGE_KIND_LABEL, type PackageUseInfo } from "@/lib/packages";

// start/end chegam como horário de Brasília "YYYY-MM-DDTHH:mm": formata sem passar por Date (sem risco de fuso)
const dm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
const hm = (s: string) => s.slice(11, 16);
const range = (a: string, b: string) => (a.slice(0, 10) === b.slice(0, 10) ? `${dm(a)} ${hm(a)} → ${hm(b)}` : `${dm(a)} ${hm(a)} → ${dm(b)} ${hm(b)}`);

/** Tabela "o que foi contabilizado". `chargedCents` = valor realmente cobrado (se diferente do cálculo, avisa). */
export default function PriceBreakdown({ breakdown, chargedCents, className = "" }: { breakdown: (Breakdown & { packageUse?: PackageUseInfo }) | null | undefined; chargedCents?: number; className?: string }) {
  const u = breakdown?.packageUse; // check-in de pacote de usos: R$ 0 aqui, o valor está no pacote
  if (u) return <div className={`text-sm ${className}`}><b>{PACKAGE_KIND_LABEL[u.kind]} do pacote “{u.plan}”</b> • uso {u.n} de {u.of} • {brl(0)} (pago no pacote)</div>;
  if (!breakdown?.periods?.length) return null;
  const charged = breakdown.periods.filter((p) => !p.waived);
  const days = charged.filter((p) => p.kind === "dia").length, nights = charged.length - days;
  // um "dia" seguido da "noite" (mesmo pacote, nenhum isento) vira uma linha só: "Diária"
  const rows: { items: typeof breakdown.periods; at: number }[] = [];
  for (let i = 0; i < breakdown.periods.length; i++) {
    const a = breakdown.periods[i], b = breakdown.periods[i + 1];
    const pair = a.kind === "dia" && b?.kind === "noite" && !a.waived && !b.waived && a.pkg === b.pkg;
    rows.push({ items: pair ? [a, b] : [a], at: i });
    if (pair) i++;
  }
  const adjusted = chargedCents !== undefined && chargedCents !== breakdown.totalCents;
  return (
    <div className={`text-sm ${className}`}>
      <div className="font-semibold">Contabilizado: {summarize(days, nights)}</div>
      <table className="mt-1 w-full">
        <tbody>
          {rows.map(({ items, at }) => {
            const p = items[0], last = items[items.length - 1];
            const pk = p.pkg !== undefined ? breakdown.packages?.[p.pkg] : undefined;
            const first = pk && breakdown.periods.findIndex((x) => x.pkg === p.pkg) === at;
            const cents = items.reduce((t, x) => t + x.cents, 0);
            return (
              <Fragment key={at}>
                {pk && first && (
                  <tr className="border-b border-asfalto/10 font-medium">
                    <td className="pt-1.5 pr-2" colSpan={2}>{PACKAGE_LABEL[pk.kind]} <span className="font-normal text-livre">· economia de {brl(pk.fullCents - pk.cents)}</span></td>
                    <td className="pt-1.5 text-right whitespace-nowrap">{brl(pk.cents)}</td>
                  </tr>
                )}
                <tr className={`border-b border-asfalto/10 ${p.waived || pk ? "text-asfalto/50" : ""}`}>
                  <td className={`py-1 pr-2 ${pk ? "pl-3" : ""}`}>{items.length === 2 ? "Diária" : p.kind === "dia" ? "Dia" : "Noite"}</td>
                  <td className="py-1 pr-2">{range(p.start, last.end)}</td>
                  <td className="py-1 text-right whitespace-nowrap">{p.waived ? <span title={`Saída até ${breakdown.checkoutTime}`}>grátis*</span> : pk ? "incluído" : brl(cents)}</td>
                </tr>
              </Fragment>
            );
          })}
          <tr className="font-semibold"><td className="pt-1" colSpan={2}>Total</td><td className="pt-1 text-right">{brl(breakdown.totalCents)}</td></tr>
        </tbody>
      </table>
      {breakdown.periods.some((p) => p.waived) && <p className="mt-1 text-xs text-asfalto/60">* Check-out até {breakdown.checkoutTime}: a manhã da saída não é cobrada para quem pernoitou.</p>}
      {adjusted && <p className="mt-1 text-xs text-asfalto/70">Valor ajustado pelo administrador para <b>{brl(chargedCents!)}</b>.</p>}
    </div>
  );
}

