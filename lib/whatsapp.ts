// Cobrança pelo WhatsApp sem API paga: o painel monta um link de conversa com a mensagem pronta;
// o admin só confere e aperta "enviar" no próprio WhatsApp. Funções puras (navegador e testes).
import { brl } from "./pricing";
import { fmtBR } from "./time";

/** Só os dígitos; vazio se não parecer telefone. */
export const phoneDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

/** Número no formato do WhatsApp (DDI + DDD + número). Sem DDI assume Brasil (55). */
export function waNumber(phone: string | null | undefined): string {
  const d = phoneDigits(phone);
  if (d.length === 10 || d.length === 11) return "55" + d;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return "";
}

/** Sem número válido, abre o WhatsApp para o admin escolher o contato (a mensagem vai junto). */
export function waLink(phone: string | null | undefined, text: string): string {
  const n = waNumber(phone);
  // api.whatsapp.com/send direto, e NÃO wa.me: o wa.me redireciona para cá e, nesse redirecionamento,
  // emojis (caracteres de 4 bytes) chegam corrompidos como "�" no WhatsApp Web/Desktop.
  return `https://api.whatsapp.com/send?${n ? `phone=${n}&` : ""}text=${encodeURIComponent(text)}`;
}

// credit_cents = já abatido com crédito/pagamento parcial: a linha cobra só o que falta (total − crédito).
export type ChargeItem = { start_at: string; end_at: string; total_cents: number; fee_cents?: number; credit_cents?: number };

/** Marcadores que o admin pode usar no texto da cobrança (Configurações). */
export const CHARGE_PLACEHOLDERS = {
  "{nome}": "primeiro nome do responsável",
  "{reservas}": "uma linha por reserva em aberto (datas e valor)",
  "{total}": "soma do que falta pagar (já descontado o crédito)",
  "{pix}": "sua chave PIX (a linha some se não houver chave)",
} as const;

export const DEFAULT_CHARGE_TEMPLATE = [
  "Oi, {nome}! Tudo bem? Passando para lembrar do pagamento da garagem:",
  "",
  "{reservas}",
  "",
  "Total: {total}",
  "Chave PIX: {pix}",
  "",
  "Depois de pagar, dá para enviar o comprovante em \"Minhas reservas\" no site. Obrigado!",
].join("\n");

/** Monta a cobrança a partir do modelo (o configurado no painel ou o padrão). */
export function chargeMessage(name: string | null | undefined, items: ChargeItem[], pixKey?: string, template?: string | null): string {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  const due = (i: ChargeItem) => i.total_cents - (i.credit_cents ?? 0);
  const total = items.reduce((s, i) => s + due(i), 0);
  // A taxa já está no valor da linha; aparece separada para a pessoa entender o que está pagando
  const reservas = items.map((i) => `• ${fmtBR(i.start_at)} → ${fmtBR(i.end_at)}: ${brl(due(i))}${i.credit_cents ? ` (de ${brl(i.total_cents)}, já descontado ${brl(i.credit_cents)} de crédito)` : ""}${i.fee_cents ? ` (inclui ${brl(i.fee_cents)} de taxa por estacionar sem agendar)` : ""}`).join("\n");
  const pix = (pixKey ?? "").trim();
  const tpl = template?.trim() ? template : DEFAULT_CHARGE_TEMPLATE;
  return tpl
    .split("\n")
    .filter((line) => pix || !line.includes("{pix}")) // sem chave PIX: some a linha inteira, não fica "Chave PIX: "
    .join("\n")
    .replace(first ? /\{nome\}/g : /,?[ \t]*\{nome\}/g, () => first) // sem nome: "Oi, {nome}!" vira "Oi!"
    .replaceAll("{reservas}", () => reservas) // função: "$" vindo de nomes/valores não vira padrão de substituição
    .replaceAll("{total}", () => brl(total))
    .replaceAll("{pix}", () => pix)
    .trim();
}

/** Cobrança de um PACOTE de usos (venda pendente). O admin ainda pode editar o texto antes de abrir o WhatsApp. */
export type PackageCharge = { name: string; planName: string; uses: number; kind: "pernoite" | "diaria"; priceCents: number; validUntil: string;
  code?: string | null; pixKey?: string | null; pixCode?: string | null; site?: string | null };
export function packageChargeMessage(c: PackageCharge): string {
  const first = (c.name ?? "").trim().split(/\s+/)[0] ?? "";
  const until = c.validUntil.split("-").reverse().join("/");
  const lines = [
    `Oi${first ? `, ${first}` : ""}! Segue o pacote da garagem:`,
    "",
    `• Plano: ${c.planName} (${c.uses} ${c.kind === "pernoite" ? "pernoites" : "diárias"} nos dias que você escolher, não precisam ser seguidos)`,
    `• Valor: ${brl(c.priceCents)}`,
    `• Válido até: ${until}`,
    "",
    ...(c.code ? [`Seu código de acesso: ${c.code}`, `No site${c.site ? ` (${c.site})` : ""}, em "Meu pacote", digite o código uma vez; depois é só marcar os dias em que for usar a vaga.`, ""] : []),
    ...(c.pixCode ? ["PIX copia e cola (já com o valor):", c.pixCode, ""] : c.pixKey ? [`Chave PIX: ${c.pixKey}`, ""] : []),
    "Depois de pagar, envie o comprovante em \"Meu pacote\". Os check-ins liberam assim que eu confirmar o pagamento. Obrigado!",
  ];
  return lines.join("\n");
}
