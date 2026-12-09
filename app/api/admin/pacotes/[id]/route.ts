import { requireAdmin } from "@/lib/auth";
import { isUuid, packageActionSchema } from "@/lib/validation";
import { adjustUses, cancelCheckin, cancelPackage, checkin, extendValidity, logPackageCharge, markPaid, newAccessCode } from "@/lib/services/packages";
import { fail } from "@/lib/errors";

type Ctx = { params: Promise<{ id: string }> };
const notFound = () => Response.json({ error: "Pacote não encontrado." }, { status: 404 });

// Ações do admin num pacote: { action: "pagar" | "checkin" | "cancelar_checkin" | "ajustar" | "estender" | "cancelar" | "novo_codigo" | "cobranca", ... }
export async function POST(req: Request, { params }: Ctx) {
  const denied = await requireAdmin(); if (denied) return denied;
  const id = (await params).id; if (!isUuid(id)) return notFound();
  const p = packageActionSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: p.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  const a = p.data;
  try {
    let r: unknown;
    switch (a.action) {
      case "pagar": r = await markPaid(id); break;
      case "checkin": r = await checkin(id, a.day, "admin"); break;
      case "cancelar_checkin": r = (await cancelCheckin(id, a.reservationId, "admin")) || null; break;
      case "ajustar": r = await adjustUses(id, a.delta, a.note); break;
      case "estender": r = await extendValidity(id, a.validUntil, a.note); break;
      case "cancelar": r = await cancelPackage(id, a.note); break;
      case "novo_codigo": { const code = await newAccessCode(id); r = code && { code }; break; }
      case "cobranca": r = (await logPackageCharge(id)) || null; break;
    }
    if (!r) return notFound();
    return Response.json(r === true ? { ok: true } : r, { status: a.action === "checkin" ? 201 : 200 });
  } catch (e) { return fail(e); }
}
