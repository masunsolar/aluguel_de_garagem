import { neighborPackageIds } from "@/lib/auth";
import { checkin } from "@/lib/services/packages";
import { limited, tooMany } from "@/lib/ratelimit";
import { isUuid, packageCheckinSchema } from "@/lib/validation";
import { fail } from "@/lib/errors";

const notFound = () => Response.json({ error: "Pacote não encontrado." }, { status: 404 });
// Check-in num dia: só em pacote que consta na SUA sessão assinada. Conhecer o id não dá permissão (BOLA).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (await limited(req, "checkin-pacote", 20, 3600)) return tooMany();
  const id = (await params).id;
  if (!isUuid(id) || !(await neighborPackageIds()).includes(id)) return notFound();
  const p = packageCheckinSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: "Escolha uma data válida." }, { status: 400 });
  try { const r = await checkin(id, p.data.day, "vizinho"); return r ? Response.json(r, { status: 201 }) : notFound(); } catch (e) { return fail(e); }
}
