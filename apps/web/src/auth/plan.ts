import { UNLIMITED_ENTITLEMENTS, type Entitlements, type PlanFeature } from "@tekzaya/shared";
import { useAuth } from "./AuthContext";

/**
 * Plan, límites y funciones de la empresa (plan SaaS F2). Llegan con `/me`: la
 * web pinta candados con esto, pero quien decide es la API.
 */
export function useEntitlements(): Entitlements {
  return useAuth().me?.entitlements ?? UNLIMITED_ENTITLEMENTS;
}

export function useHasFeature(feature: PlanFeature): boolean {
  return useEntitlements().features[feature];
}

/** Dónde se cambia de plan. Solo el administrador entra; al resto se le pide que hable con él. */
export const PLAN_PATH = "/administracion/plan";
