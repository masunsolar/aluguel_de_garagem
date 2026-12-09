import { requireAdmin } from "@/lib/auth";
import { getAdvanceDays, getChargeTemplate, getPackagePlans, savePackagePlans, getGarageName, getMaxUnpaid, getMonthlyCost, getNoBookingFee, getPix, getPricing, getTimeStep, saveSettings, settingsHistory } from "@/lib/settings";
import { packagePlansSchema, settingsSchema } from "@/lib/validation";

export async function GET() {
  return (await requireAdmin()) ?? Response.json({ pricing: await getPricing(), garageName: await getGarageName(), pix: await getPix(), maximumReservationAdvanceDays: await getAdvanceDays(), maxUnpaidReservations: await getMaxUnpaid(), chargeTemplate: await getChargeTemplate(), timeStepMinutes: await getTimeStep(), monthlyCost: await getMonthlyCost(), noBookingFee: await getNoBookingFee(), packagePlans: await getPackagePlans(), history: await settingsHistory() });
}
export async function PUT(req: Request) {
  const denied = await requireAdmin(); if (denied) return denied;
  const p = settingsSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return Response.json({ error: p.error.issues.find((i) => i.code === "custom")?.message ?? "Valores inválidos." }, { status: 400 });
  // Planos de pacote: validados à parte (mensagem clara) e gravados com auditoria. Ausente = não mexe.
  const plans = p.data.packagePlans === undefined ? null : packagePlansSchema.safeParse(p.data.packagePlans);
  if (plans && !plans.success) return Response.json({ error: `Planos de pacote: ${plans.error.issues[0]?.message ?? "valores inválidos."}` }, { status: 400 });
  await saveSettings(p.data.pricing, p.data.garageName, p.data.maximumReservationAdvanceDays, p.data.pix, p.data.maxUnpaidReservations, p.data.chargeTemplate, p.data.timeStepMinutes, p.data.monthlyCost, p.data.noBookingFee);
  if (plans?.success) await savePackagePlans(plans.data);
  return Response.json({ ok: true });
}
