import { PLAN_CATALOG } from "@tekzaya/shared";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { env } from "../config/env";
import { Plan } from "../models/billing.models";
import { invalidatePlanCache } from "../modules/billing/entitlements";

/**
 * Siembra el catálogo de planes desde `@tekzaya/shared` (plan SaaS §4.5).
 * Idempotente: crea los que faltan y deja como están los que ya existen, porque
 * desde F5 los edita la consola y la semilla no debe pisar esos cambios.
 * Con `overwrite` los devuelve a los valores del archivo.
 */
export async function seedPlans({ overwrite = false } = {}): Promise<void> {
  for (const definition of PLAN_CATALOG) {
    await Plan.updateOne(
      { code: definition.code },
      overwrite ? { $set: definition } : { $setOnInsert: definition },
      { upsert: true },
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
