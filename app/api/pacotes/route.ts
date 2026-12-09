import { neighborPackageIds, rememberPackage } from "@/lib/auth";
import { findPackageByCode, listMinePackages } from "@/lib/services/packages";
import { limited, tooMany } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
// "Meu pacote": só os pacotes ligados a ESTE aparelho (cookie assinado). Sem apto, placa ou telefone.
export async function GET() { return Response.json(await listMinePackages(await neighborPackageIds())); }
// Liga o pacote a este aparelho com o código de acesso (o banco guarda só o hash). Depois disso o aparelho lembra.
export async function POST(req: Request) {
  if (await limited(req, "codigo-pacote", 10, 900)) return tooMany(); // impede tentar códigos em massa
  const { code } = await req.json().catch(() => ({ code: "" }));
  const id = typeof code === "string" && code.trim().length >= 8 && code.trim().length <= 40 ? await findPackageByCode(code.trim()) : null;
  if (!id) return Response.json({ error: "Código não encontrado." }, { status: 404 });
  await rememberPackage(id);
  return Response.json({ ok: true });
}
