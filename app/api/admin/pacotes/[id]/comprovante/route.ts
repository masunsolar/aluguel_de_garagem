import { requireAdmin } from "@/lib/auth";
import { isUuid } from "@/lib/validation";
import { addPackageReceipt } from "@/lib/services/packages";
import { readReceiptUpload } from "@/lib/files";
import { fail } from "@/lib/errors";

// Admin anexa comprovante em qualquer pacote (ex.: a moradora mandou pelo WhatsApp). Não marca como pago.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin(); if (denied) return denied;
  const id = (await params).id;
  if (!isUuid(id)) return Response.json({ error: "Pacote não encontrado." }, { status: 404 });
  const f = await readReceiptUpload(req); if (f instanceof Response) return f;
  try {
    return (await addPackageReceipt(id, f.bytes, f.mime, "admin")) ? Response.json({ ok: true }, { status: 201 }) : Response.json({ error: "Pacote não encontrado." }, { status: 404 });
  } catch (e) { return fail(e); }
}
