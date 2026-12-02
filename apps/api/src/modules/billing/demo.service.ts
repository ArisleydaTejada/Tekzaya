import { DAY_MS } from "@tekzaya/shared";
import { AppError } from "../../middleware/errors";
import { Subscription } from "../../models/billing.models";
import { Tenant } from "../../models/tenant.model";
import { requireTenantId } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";
import { billingNow } from "./clock";
import { markInvoicePaid, runBillingCycle } from "./payments.service";

/**
 * Controles de la demostración (plan SaaS §7.7) sobre la empresa del contexto.
 * Los usan Plan y facturación (fuera de producción) y la consola de plataforma.
 * Cada uno devuelve qué hizo el ciclo de facturación.
 */

/** Adelanta el reloj de facturación de la empresa. No toca el SLA. */
export async function advanceBillingClock(days: number): Promise<string> {
  await Tenant.updateOne({ _id: requireTenantId() }, { $inc: { billingClockOffsetDays: days } });
  invalidateTenantCache();
  return runBillingCycle();
}

/** Justo hasta la próxima renovación, o hasta el fin de la prueba. */
export async function advanceToNextRenewal(): Promise<string> {
  const tenant = (await Tenant.findById(requireTenantId()).lean())!;
  const sub = await Subscription.findOne({}).lean();
  const target = sub?.status === "trialing" ? sub.trialEndsAt : sub?.currentPeriodEnd;
  if (!target) throw new AppError(409, "nothing_due", "No hay una renovación pendiente");
  const days = Math.max(1, Math.ceil((target.getTime() - billingNow(tenant).getTime()) / DAY_MS));
  return advanceBillingClock(days);
}

export async function endTrialNow(): Promise<string> {
  const tenant = (await Tenant.findById(requireTenantId()).lean())!;
  const sub = await Subscription.findOne({});
  if (sub?.status !== "trialing") throw new AppError(409, "not_trialing", "La empresa no está en prueba");
  const ended = new Date(billingNow(tenant).getTime() - 1000);
  await Subscription.updateOne({}, { $set: { trialEndsAt: ended, currentPeriodEnd: ended } });
  await Tenant.updateOne({ _id: tenant._id }, { $set: { trialEndsAt: ended } });
  invalidateTenantCache();
  return runBillingCycle();
}

export async function failNextRenewal(): Promise<string> {
  const updated = await Subscription.updateOne({ status: "active" }, { $set: { forceRenewalFailure: true } });
  if (!updated.matchedCount) throw new AppError(409, "not_active", "No hay una suscripción pagada que renovar");
  return "la próxima renovación fallará";
}

export async function markPaidByTransfer(number: string): Promise<string> {
  const invoice = await markInvoicePaid(number);
  return `${invoice.number} marcada como pagada`;
}
