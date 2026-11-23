import { PLAN_CATALOG, planDefinition, type PlanDefinition } from "@tekzaya/shared";
import { API_URL } from "./site";

/**
 * Los planes de la tabla de precios (plan SaaS §9.1). Se leen de la API al
 * compilar, que es lo que se cobra de verdad y lo que edita la consola. Si la
 * API no responde, se usa el catálogo de `@tekzaya/shared`: la página se
 * construye igual.
 */
export async function loadPlans(): Promise<{ plans: PlanDefinition[]; source: "api" | "catalog" }> {
  try {
    const response = await fetch(`${API_URL}/api/v1/public/plans`, { signal: AbortSignal.timeout(2500) });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const plans = planDefinition.array().parse(await response.json());

    if (plans.length) return { plans, source: "api" };
  } catch (error) {
    console.warn(`[landing] precios del catálogo local: la API no respondió (${error instanceof Error ? error.message : String(error)})`);
  }

  return { plans: PLAN_CATALOG.filter((plan) => plan.isPublic && plan.isActive), source: "catalog" };
}

const grouped = new Intl.NumberFormat("es", { useGrouping: "always", maximumFractionDigits: 2 });

/** `$60`, `$1.200`: con el separador de miles en español. */
export function usd(cents: number): string {
  return `$${grouped.format(cents / 100)}`;
}

export function priceOf(plan: PlanDefinition, interval: "month" | "year"): number {
  return plan.prices.find((price) => price.interval === interval)?.amount ?? 0;
}
