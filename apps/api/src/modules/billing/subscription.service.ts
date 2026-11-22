import {
  priceFor,
  TRIAL_DAYS,
  type BillingInterval,
  type PlanCode,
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

/** Ingreso mensual de una suscripción, en centavos (anual ÷ 12). */
export function monthlyRevenue(
  plan: { prices: { interval: string; amount: number }[]; limits: { minAgents: number } },
  interval: BillingInterval,
  seats: number,
): number {
  const total = priceFor(plan as never, interval, seats);
  return interval === "year" ? Math.round(total / 12) : total;
}

export interface AssignPlanOptions {
  status?: SubscriptionStatus;
  interval?: BillingInterval;
  seats?: number;
  /** Fecha de referencia (la semilla fecha hacia atrás). */
  now?: Date;
}

export async function assignPlan(
  tenantId: Types.ObjectId,
  code: PlanCode,
  { status = "active", interval = "month", seats, now = new Date() }: AssignPlanOptions = {},
): Promise<void> {
  const plan = await Plan.findOne({ code }).lean();
  if (!plan) throw new Error(`No existe el plan «${code}»: siembra el catálogo con seedPlans()`);
  const finalSeats = Math.max(seats ?? plan.limits.minAgents, plan.limits.minAgents);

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
          seats: finalSeats,
          status,
          currentPeriodStart: now,
          currentPeriodEnd: trialEndsAt ?? periodEnd,
          cancelAtPeriodEnd: false,
          ...(trialEndsAt ? { trialEndsAt } : {}),
        },
        ...(trialEndsAt ? {} : { $unset: { trialEndsAt: 1 } }),
      },
      { upsert: true },
    );
    // Una prueba no factura: su MRR es 0 hasta que pague.
    const mrrAfter = trialing ? 0 : monthlyRevenue(plan, interval, finalSeats);
    await SubscriptionEvent.create({
      type: previous ? "upgraded" : trialing ? "trial_started" : "created",
      mrrBefore: 0,
      mrrAfter,
      at: now,
      meta: { planCode: code, seats: finalSeats, interval },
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
    seats: sub.seats,
    status: sub.status,
    currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd ?? false,
  };
}
