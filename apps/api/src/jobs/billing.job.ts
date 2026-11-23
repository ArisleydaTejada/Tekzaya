import { Subscription } from "../models/billing.models";
import { Tenant } from "../models/tenant.model";
import { runBillingCycle } from "../modules/billing/payments.service";
import { runAsPlatform, runAsTenant } from "../tenancy/context";

/**
 * Facturación diaria (plan SaaS §7.4, paso 5, y §7.6): renueva lo que venció,
 * pasa a `past_due` lo que no se pudo cobrar, a solo lectura y a suspendida
 * según los días, termina las pruebas y las cancelaciones, y avisa por correo.
 *
 * No usa `forEachTenant`: también recorre las empresas suspendidas y canceladas,
 * que son justo las que este trabajo tiene que mover.
 */
export async function runBillingJob(): Promise<Record<string, string>> {
  const tenantIds = await runAsPlatform(() => Subscription.distinct("tenantId"));
  const tenants = await Tenant.find({ _id: { $in: tenantIds }, deletedAt: null }).select("slug").lean();
  const results: Record<string, string> = {};
  for (const tenant of tenants) {
    try {
      results[tenant.slug] = await runAsTenant(tenant._id, runBillingCycle);
    } catch (error) {
      console.error(`[job:facturacion] ${tenant.slug} falló:`, error);
      results[tenant.slug] = "error";
    }
  }
  return results;
}
