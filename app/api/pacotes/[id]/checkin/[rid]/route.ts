import { neighborPackageIds } from "@/lib/auth";
import { cancelCheckin } from "@/lib/services/packages";
import { limited, tooMany } from "@/lib/ratelimit";
import { isUuid } from "@/lib/validation";
import { fail } from "@/lib/errors";

// Cancela um check-in FUTURO de um pacote deste aparelho: o uso volta ao pacote (nada de dinheiro).
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string; rid: string }> }) {
  if (await limited(req, "cancelar", 10, 3600)) return tooMany();
  const { id, rid } = await params;
  try {
    if (!isUuid(id) || !isUuid(rid) || !(await neighborPackageIds()).includes(id) || !(await cancelCheckin(id, rid, "vizinho")))
      return Response.json({ error: "Check-in não encontrado ou não pode mais ser cancelado." }, { status: 404 });
    return Response.json({ ok: true });
  } catch (e) { return fail(e); }
}
