import {
  UNLIMITED_ENTITLEMENTS,
  type BillingInterval,
  type Entitlements,
  type PlanCode,
  type PlanFeature,
} from "@tekzaya/shared";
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

/** Página de pago simulado (plan SaaS F4, §7.4). */
export const PAY_PATH = "/facturacion/pagar";

export function payPlanPath(plan: PlanCode, interval: BillingInterval): string {
  return `${PAY_PATH}?${new URLSearchParams({ plan, interval }).toString()}`;
}

export function payInvoicePath(number: string): string {
  return `${PAY_PATH}?${new URLSearchParams({ factura: number }).toString()}`;
}

/** Pagar el próximo período antes de que venza. */
export const RENEW_PATH = `${PAY_PATH}?renovar=1`;
