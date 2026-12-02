import mongoose from "mongoose";
import { env } from "../config/env";
import { Tenant } from "../models/tenant.model";
import { runAsTenant } from "../tenancy/context";
import { printMaintenanceSummary, seedMaintenance } from "./maintenance";

/**
 * Siembra solo el módulo 2 sobre una base que ya tiene el módulo 1: no toca
 * áreas, personas, tickets, mensajes ni reportes. Útil para añadir los activos a
 * una demo en marcha sin perder lo que se hizo en ella. Lo único que quita de los
 * tickets son los vínculos a equipos y OT, que dejan de existir.
 */
async function main(): Promise<void> {
  console.log(`Conectando a ${env.MONGODB_URI}`);
  await mongoose.connect(env.MONGODB_URI);
  // La empresa de DEV_TENANT, o la que se pase: `npm run seed:maintenance -- beta`.
  const slug = process.argv[2] ?? env.DEV_TENANT;
  const tenant = await Tenant.findOne({ slug }).lean();
  if (!tenant) throw new Error(`No existe la empresa «${slug}»: ejecuta primero npm run seed.`);
  const summary = await runAsTenant(tenant._id, () => seedMaintenance(new Date()));
  printMaintenanceSummary(summary, summary.workOrders);
  await mongoose.disconnect();
}

main().catch((error: unknown) => {
  console.error("La semilla de mantenimiento falló:", error);
  process.exit(1);
});
