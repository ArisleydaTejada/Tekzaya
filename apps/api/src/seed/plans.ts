import { PLAN_CATALOG } from "@tekzaya/shared";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { env } from "../config/env";
import { Plan } from "../models/billing.models";
import { invalidatePlanCache } from "../modules/billing/entitlements";

/**
 * Siembra el catálogo de planes desde `@tekzaya/shared` (plan SaaS §4.5).
 * Desde F5 la consola edita el catálogo, así que por omisión solo crea los planes
 * que faltan y pone al día los que aún tienen el formato de antes del precio fijo
 * (con `minAgents`). Con `overwrite` los devuelve a los valores del archivo: lo
 * usan la semilla completa y las pruebas.
 */
export async function seedPlans({ overwrite = env.NODE_ENV === "test" } = {}): Promise<void> {
  for (const definition of PLAN_CATALOG) {
    const legacy = await Plan.exists({ code: definition.code, "limits.minAgents": { $exists: true } });
    await Plan.updateOne(
      { code: definition.code },
      overwrite || legacy
        ? { $set: definition, $unset: { "limits.minAgents": 1 } }
        : { $setOnInsert: definition },
      { upsert: true },
    );
  }
  invalidatePlanCache();
}

/**
 * Completa en los planes guardados los límites añadidos después, con el valor
 * del catálogo, sin tocar lo que la consola ya editó. Va al arrancar la API.
 */
export async function backfillPlanLimits(): Promise<void> {
  for (const definition of PLAN_CATALOG) {
    await Plan.updateOne(
      { code: definition.code, "limits.maxSupervisorsPerArea": { $exists: false } },
      { $set: { "limits.maxSupervisorsPerArea": definition.limits.maxSupervisorsPerArea ?? 1 } },
    );
    await Plan.updateOne(
      { code: definition.code, "limits.maxAdmins": { $exists: false } },
      { $set: { "limits.maxAdmins": definition.limits.maxAdmins ?? 1 } },
    );
  }
  invalidatePlanCache();
}

// `npm run seed:plans [-- --overwrite]`
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await mongoose.connect(env.MONGODB_URI);
  await seedPlans({ overwrite: process.argv.includes("--overwrite") });
  console.log(`Catálogo de planes al día: ${PLAN_CATALOG.map((plan) => plan.name).join(", ")}`);
  await mongoose.disconnect();
}
