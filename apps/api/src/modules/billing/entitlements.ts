import {
  resolveEntitlements,
  type Entitlements,
  type LimitsOverride,
  type PlanDefinition,
  type PlanLimits,
} from "@tekzaya/shared";
import type { Types } from "mongoose";
import { Plan } from "../../models/billing.models";
import { Tenant } from "../../models/tenant.model";
import { requireTenantId } from "../../tenancy/context";

/**
 * Qué puede hacer la empresa en curso: su plan unido a sus excepciones
 * (plan SaaS §4.4). Se lee de la base en cada llamada: solo la piden las rutas
 * que crean cosas y `/me`, y así un cambio de plan surte efecto al momento.
 */

type PlanShape = Pick<PlanDefinition, "code" | "name" | "limits" | "features">;

// El catálogo casi nunca cambia: se recuerda un minuto. La consola (F5) lo
// invalida al editarlo.
const PLAN_CACHE_MS = 60_000;
const planCache = new Map<string, { plan: PlanShape | null; at: number }>();

export function invalidatePlanCache(): void {
  planCache.clear();
}

async function loadPlan(planId: Types.ObjectId): Promise<PlanShape | null> {
  const key = String(planId);
  const hit = planCache.get(key);
  if (hit && Date.now() - hit.at < PLAN_CACHE_MS) return hit.plan;
  const plan = await Plan.findById(planId).select("code name limits features").lean<PlanShape>();
  planCache.set(key, { plan, at: Date.now() });
  return plan;
}

export async function entitlementsOf(tenantId: Types.ObjectId | string): Promise<Entitlements> {
  const tenant = await Tenant.findById(tenantId)
    .select("planId limitsOverride downgradeGrace billingClockOffsetDays")
    .lean();
  if (!tenant?.planId) return resolveEntitlements(null);
  const plan = await loadPlan(tenant.planId);
  const ent = resolveEntitlements(plan, (tenant.limitsOverride as LimitsOverride | undefined) ?? null);

  // Tras bajar de plan con cosas de sobra, 14 días con los límites de antes (§4.4).
  const grace = tenant.downgradeGrace;
  const now = Date.now() + (tenant.billingClockOffsetDays ?? 0) * 86_400_000;
  if (grace?.until && grace.until.getTime() > now && grace.limits) {
    ent.limits = withGraceLimits(ent.limits, grace.limits as Partial<PlanLimits>);
  }
  return ent;
}

/** El más generoso de cada límite; `null` es "sin límite" y gana siempre. */
function withGraceLimits(limits: PlanLimits, previous: Partial<PlanLimits>): PlanLimits {
  const merged = { ...limits } as Record<string, number | null>;
  for (const key of ["maxAgents", "maxAreas", "maxAssets", "maxPreventivePlans", "maxSupervisorsPerArea", "maxAdmins", "storageGb", "aiActionsPerMonth"] as const) {
    const before = previous[key];
    const now = merged[key];
    if (before === undefined || now === null) continue;
    merged[key] = before === null ? null : Math.max(before, now ?? 0);
  }
  return merged as unknown as PlanLimits;
}

export function currentEntitlements(): Promise<Entitlements> {
  return entitlementsOf(requireTenantId("Plan de la empresa"));
}
