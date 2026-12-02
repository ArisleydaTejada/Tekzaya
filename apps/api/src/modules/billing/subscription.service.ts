import {
  priceFor,
  TRIAL_DAYS,
  type BillingInterval,
  type PlanCode,
  type PlanDefinition,
  type SubscriptionStatus,
  type SubscriptionView,
} from "@tekzaya/shared";
import type { Types } from "mongoose";
import { Plan, Subscription, SubscriptionEvent } from "../../models/billing.models";
import { Tenant } from "../../models/tenant.model";
import { runAsTenant } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";

/**
 * Asignar un plan a una empresa. En F2 lo usan la semilla y las pruebas; F4 lo
 * llamará al aprobarse un pago y F5 desde la consola.
 */

/** Un precio del período llevado a un mes, en centavos (anual ÷ 12). */
export function toMonthly(amount: number, interval: BillingInterval): number {
  return interval === "year" ? Math.round(amount / 12) : amount;
}

/** Ingreso mensual de un plan del catálogo. */
export function monthlyRevenue(plan: Pick<PlanDefinition, "prices">, interval: BillingInterval): number {
  return toMonthly(priceFor(plan, interval), interval);
}

/**
 * Lo que paga de verdad una suscripción por período: el precio con que se
 * contrató o, en las anteriores a F5, el del catálogo.
 */
export function unitAmountOf(
  sub: { unitAmount?: number | null; interval?: string | null },
  plan: Pick<PlanDefinition, "prices"> | null,
): number {
  if (typeof sub.unitAmount === "number") return sub.unitAmount;
  return plan ? priceFor(plan, (sub.interval ?? "month") as BillingInterval) : 0;
}

/** La 4242 (§7.3): aprueba el pago y todas las renovaciones. */
export const SEEDED_CARD = { brand: "visa", last4: "4242", testCard: "success" } as const;

export interface AssignPlanOptions {
  status?: SubscriptionStatus;
  interval?: BillingInterval;
  /** Fecha de referencia (la semilla fecha hacia atrás). */
  now?: Date;
}

export async function assignPlan(
  tenantId: Types.ObjectId,
  code: PlanCode,
  { status = "active", interval = "month", now = new Date() }: AssignPlanOptions = {},
): Promise<void> {
  const plan = await Plan.findOne({ code }).lean<PlanDefinition & { _id: Types.ObjectId }>();
  if (!plan) throw new Error(`No existe el plan «${code}»: siembra el catálogo con seedPlans()`);

  const trialing = status === "trialing";
  const trialEndsAt = trialing ? new Date(now.getTime() + TRIAL_DAYS * 86_400_000) : undefined;
  const periodEnd = new Date(now);
  if (interval === "year") periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + 1);
  else periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);

  await runAsTenant(tenantId, async () => {
    const previous = await Subscription.findOne({}).lean();
    await Subscription.updateOne(
      {},
      {
        $set: {
          planId: plan._id,
          interval,
          unitAmount: priceFor(plan, interval),
          status,
          currentPeriodStart: now,
          currentPeriodEnd: trialEndsAt ?? periodEnd,
          cancelAtPeriodEnd: false,
          ...(trialEndsAt ? { trialEndsAt } : {}),
          // Una suscripción pagada fuera de la app (semilla, migración, consola) renueva
          // con la tarjeta de prueba que siempre aprueba; si no, fallaría al mes (F4).
          ...(status === "active" && !previous?.paymentMethod?.last4 ? { paymentMethod: SEEDED_CARD } : {}),
        },
        // `seats` es de antes del precio fijo por plan: ya no se usa.
        $unset: { seats: 1, ...(trialEndsAt ? {} : { trialEndsAt: 1 }) },
      },
      { upsert: true },
    );
    // Una prueba no factura: su MRR es 0 hasta que pague.
    const mrrAfter = trialing ? 0 : monthlyRevenue(plan, interval);
    const previousPlan = previous?.status === "active" ? await Plan.findById(previous.planId).lean<PlanDefinition>() : null;
    const mrrBefore = previous && previousPlan
      ? toMonthly(unitAmountOf(previous, previousPlan), (previous.interval ?? "month") as BillingInterval)
      : 0;
    await SubscriptionEvent.create({
      type: !previous ? (trialing ? "trial_started" : "created") : mrrAfter >= mrrBefore ? "upgraded" : "downgraded",
      mrrBefore,
      mrrAfter,
      at: now,
      meta: { planCode: code, interval },
    });
  });

  await Tenant.updateOne(
    { _id: tenantId },
    { $set: { planId: plan._id, status: trialing ? "trialing" : "active", ...(trialEndsAt ? { trialEndsAt } : {}) } },
  );
  invalidateTenantCache();
}

export async function currentSubscription(): Promise<SubscriptionView | null> {
  const sub = await Subscription.findOne({}).lean();
  if (!sub) return null;
  const plan = await Plan.findById(sub.planId).select("code").lean();
  if (!plan) return null;
  return {
    planCode: plan.code,
    interval: sub.interval ?? "month",
    status: sub.status,
    currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd ?? false,
  };
}
