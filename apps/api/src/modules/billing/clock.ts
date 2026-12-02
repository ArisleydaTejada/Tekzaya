import {
  billingPhase,
  DAY_MS,
  PAST_DUE_GRACE_DAYS,
  PAST_DUE_SUSPEND_DAYS,
  type BillingInterval,
  type BillingState,
} from "@tekzaya/shared";
import type { TenantDoc } from "../../models/tenant.model";

/**
 * La hora de la facturación de una empresa. La demostración la adelanta N días
 * (`billingClockOffsetDays`, §7.7) para enseñar una renovación o un impago sin
 * esperar; el SLA y el resto de la app siguen con la hora real.
 */
export function billingNow(tenant: { billingClockOffsetDays?: number | null }, real = new Date()): Date {
  return new Date(real.getTime() + (tenant.billingClockOffsetDays ?? 0) * DAY_MS);
}

export function addInterval(date: Date, interval: BillingInterval): Date {
  const next = new Date(date);
  if (interval === "year") next.setUTCFullYear(next.getUTCFullYear() + 1);
  else next.setUTCMonth(next.getUTCMonth() + 1);
  return next;
}

export function billingStateOf(tenant: TenantDoc): BillingState {
  const now = billingNow(tenant);
  const since = tenant.pastDueSince ?? null;
  const pastDue = tenant.status === "past_due" || tenant.status === "suspended";
  return {
    tenantStatus: tenant.status ?? "active",
    phase: billingPhase(tenant.status, since, now),
    now: now.toISOString(),
    pastDueSince: pastDue && since ? since.toISOString() : null,
    readOnlyAt: pastDue && since ? new Date(since.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS).toISOString() : null,
    suspendAt: pastDue && since ? new Date(since.getTime() + PAST_DUE_SUSPEND_DAYS * DAY_MS).toISOString() : null,
    trialEndsAt: tenant.status === "trialing" && tenant.trialEndsAt ? tenant.trialEndsAt.toISOString() : null,
    downgradeGraceUntil:
      tenant.downgradeGrace?.until && tenant.downgradeGrace.until > now ? tenant.downgradeGrace.until.toISOString() : null,
    overLimitSince: tenant.overLimitSince ? tenant.overLimitSince.toISOString() : null,
  };
}

