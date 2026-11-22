import { resolveEntitlements, type Entitlements, type LimitsOverride, type PlanDefinition } from "@tekzaya/shared";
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
  const tenant = await Tenant.findById(tenantId).select("planId limitsOverride").lean();
  if (!tenant?.planId) return resolveEntitlements(null);
  const plan = await loadPlan(tenant.planId);
  return resolveEntitlements(plan, (tenant.limitsOverride as LimitsOverride | undefined) ?? null);
}

export function currentEntitlements(): Promise<Entitlements> {
  return entitlementsOf(requireTenantId("Plan de la empresa"));
}
