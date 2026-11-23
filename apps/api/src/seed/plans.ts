import { PLAN_CATALOG } from "@tekzaya/shared";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import { env } from "../config/env";
import { Plan } from "../models/billing.models";
import { invalidatePlanCache } from "../modules/billing/entitlements";

/**
 * Siembra el catálogo de planes desde `@tekzaya/shared` (plan SaaS §4.5).
 * Idempotente. Mientras no exista la consola (F5), el archivo manda: cada pasada
 * deja precios, límites y funciones como están en el código, y quita el mínimo
 * de técnicos de cuando se cobraba por técnico. Cuando F5 permita editar el
 * catálogo, esto pasará a crear solo los planes que falten.
 */
export async function seedPlans(): Promise<void> {
  for (const definition of PLAN_CATALOG) {
    await Plan.updateOne(
      { code: definition.code },
      { $set: definition, $unset: { "limits.minAgents": 1 } },
      { upsert: true },
    );
  }
  invalidatePlanCache();
}

// `npm run seed:plans`
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await mongoose.connect(env.MONGODB_URI);
  await seedPlans();
  console.log(`Catálogo de planes al día: ${PLAN_CATALOG.map((plan) => plan.name).join(", ")}`);
  await mongoose.disconnect();
}
