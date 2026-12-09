import { requireAdmin } from "@/lib/auth";
import { packageSaleSchema } from "@/lib/validation";
import { createSale, packagesOverview } from "@/lib/services/packages";
import { fail } from "@/lib/errors";

export const dynamic = "force-dynamic";
// Painel de pacotes: planos, vendas (saldo, check-ins, comprovantes, histórico) e aviso de PIX incompleto.
export async function GET() { return (await requireAdmin()) ?? Response.json(await packagesOverview()); }
// Nova venda. Devolve o código de acesso, que só aparece AGORA (o banco guarda o hash).
export async function POST(req: Request) {
  const denied = await requireAdmin(); if (denied) return denied;
  const p = packageSaleSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: p.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  try { return Response.json(await createSale(p.data), { status: 201 }); } catch (e) { return fail(e); }
}
