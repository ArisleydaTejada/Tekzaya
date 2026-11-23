import mongoose from "mongoose";
import { env } from "../config/env";
import { Subscription } from "../models/billing.models";
import { Tenant } from "../models/tenant.model";
import { SEEDED_CARD } from "../modules/billing/subscription.service";
import { seedPlans } from "../seed/plans";
import { alignIndexes } from "../tenancy/indexes";
import { runAsPlatform } from "../tenancy/context";

/**
 * Cobro simulado (plan SaaS F4). Idempotente:
 *
 * 1. Crea los índices de `invoices`.
 * 2. Pone el catálogo al precio fijo por plan y quita el mínimo de técnicos de
 *    los planes y los técnicos contratados (`seats`) de las suscripciones.
 * 3. Las suscripciones pagadas sin tarjeta (las de F2, asignadas por la semilla o
 *    la migración) reciben la 4242. Sin tarjeta, su primera renovación fallaría y
 *    la empresa pasaría a impago.
 *
 *   npm run migrate:billing --workspace @tekzaya/api
 */
async function main(): Promise<void> {
  console.log(`Conectando a ${env.MONGODB_URI}`);
  await mongoose.connect(env.MONGODB_URI, { autoIndex: false });
  await alignIndexes(console.log);

  console.log("Catálogo de planes con precio fijo…");
  await seedPlans();
  await runAsPlatform(() => Subscription.collection.updateMany({ seats: { $exists: true } }, { $unset: { seats: "" } }));

  const result = await runAsPlatform(() =>
    Subscription.updateMany(
      { status: "active", "paymentMethod.last4": { $exists: false } },
      { $set: { paymentMethod: SEEDED_CARD } },
    ),
  );
  console.log(
    result.modifiedCount
      ? `Listo: ${result.modifiedCount} suscripciones con la tarjeta de prueba 4242.`
      : "Todas las suscripciones pagadas ya tenían tarjeta.",
  );
  const offset = await Tenant.countDocuments({ billingClockOffsetDays: { $gt: 0 } });
  if (offset) console.log(`Aviso: ${offset} empresas tienen el reloj de facturación adelantado (controles de demostración).`);

  await mongoose.disconnect();
}

main().catch((error: unknown) => {
  console.error("La migración falló:", error);
  process.exit(1);
});
