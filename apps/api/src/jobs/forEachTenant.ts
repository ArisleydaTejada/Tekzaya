import { TENANT_OPEN_STATUSES } from "@tekzaya/shared";
import { Tenant } from "../models/tenant.model";
import { runAsTenant } from "../tenancy/context";

/**
 * Corre un trabajo una vez por empresa, dentro de su contexto: cada una con su
 * jornada, sus festivos y sus datos (plan SaaS §3.5). Si una falla, se anota y se
 * sigue con las demás; una empresa con datos raros no deja sin avisos al resto.
 *
 * Entran las empresas que pueden usar la app, también las que tienen un pago
 * pendiente: sus tickets siguen corriendo y el SLA tiene que avisar.
 */
export async function forEachTenant<T>(
  name: string,
  task: () => Promise<T>,
): Promise<Record<string, T | "error">> {
  const tenants = await Tenant.find({ status: { $in: TENANT_OPEN_STATUSES }, deletedAt: null })
    .select("slug")
    .lean();
  const results: Record<string, T | "error"> = {};
  for (const tenant of tenants) {
    try {
      results[tenant.slug] = await runAsTenant(tenant._id, task);
    } catch (error) {
      console.error(`[job:${name}] ${tenant.slug} falló:`, error);
      results[tenant.slug] = "error";
    }
  }
  return results;
}
