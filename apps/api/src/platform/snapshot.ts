import { DAY_MS } from "@tekzaya/shared";
import { WorkOrder } from "../models/maintenance.models";
import { JobRun, TenantUsageDaily } from "../models/platform.models";
import { Ticket } from "../models/ticket.model";
import { Tenant } from "../models/tenant.model";
import { User } from "../models/user.model";
import { countUsage } from "../modules/billing/usage";
import { runAsPlatform, runAsTenant } from "../tenancy/context";

/**
 * `platformSnapshot.job` (plan SaaS §8.3): una fila por empresa y día en
 * `tenant_usage_daily`. Las gráficas y la salud de la consola leen de aquí.
 * Idempotente: repetir un día lo reescribe con los mismos números.
 */

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

async function snapshotTenantDay(dayStart: Date): Promise<Record<string, number>> {
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const inDay = { $gte: dayStart, $lt: dayEnd };
  const [agents, requesters, activeUsers1, activeUsers30, ticketsCreated, workOrdersCreated, assets, storageBytes, aiActions] =
    await Promise.all([
      countUsage("agents"),
      User.countDocuments({ role: "requester", status: { $ne: "disabled" } }),
      User.countDocuments({ lastLoginAt: inDay }),
      User.countDocuments({ lastLoginAt: { $gte: new Date(dayEnd.getTime() - 30 * DAY_MS), $lt: dayEnd } }),
      Ticket.countDocuments({ createdAt: inDay }),
      WorkOrder.countDocuments({ createdAt: inDay }),
      countUsage("assets"),
      countUsage("storage"),
      countUsage("aiActions"),
    ]);
  return { agents, requesters, activeUsers1, activeUsers30, ticketsCreated, workOrdersCreated, assets, storageBytes, aiActions };
}

/**
 * Fotografía los últimos `days` días (hoy incluido). La pasada nocturna usa 2
 * (ayer cerrado y hoy en curso); la semilla, más, para que las gráficas tengan
 * historia. Las cuentas de personas y activos son las de hoy en todos los días.
 */
export async function runPlatformSnapshot({ days = 2, now = new Date() } = {}): Promise<Record<string, string>> {
  const tenants = await Tenant.find({ deletedAt: null, slug: { $not: /^hist-/ } }).select("slug").lean();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const results: Record<string, string> = {};
  const errors: string[] = [];

  for (const tenant of tenants) {
    try {
      await runAsTenant(tenant._id, async () => {
        for (let back = days - 1; back >= 0; back--) {
          const dayStart = new Date(today.getTime() - back * DAY_MS);
          const row = await snapshotTenantDay(dayStart);
          await runAsPlatform(() =>
            TenantUsageDaily.updateOne({ tenantId: tenant._id, day: dayKey(dayStart) }, { $set: row }, { upsert: true }),
          );
        }
      });
      results[tenant.slug] = `${days} días`;
    } catch (error) {
      results[tenant.slug] = "error";
      errors.push(`${tenant.slug}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await recordJobRun("instantaneas-de-uso", errors);
  return results;
}

/** Para la pantalla Sistema (§8.2): cuándo corrió cada trabajo y qué empresas fallaron. */
export async function recordJobRun(name: string, errors: readonly string[]): Promise<void> {
  try {
    await runAsPlatform(() =>
      JobRun.updateOne({ _id: name }, { $set: { lastRunAt: new Date(), ok: errors.length === 0, errors: errors.slice(0, 20) } }, { upsert: true }),
    );
  } catch (error) {
    console.warn(`[job:${name}] no se pudo anotar la pasada:`, error);
  }
}
