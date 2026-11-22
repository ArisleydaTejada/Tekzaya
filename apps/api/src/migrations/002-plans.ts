import { PLAN_CODES, type PlanCode } from "@tekzaya/shared";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { env } from "../config/env";
import { Tenant } from "../models/tenant.model";
import { User } from "../models/user.model";
import { assignPlan } from "../modules/billing/subscription.service";
import { AGENT_FILTER } from "../modules/billing/usage";
import { seedPlans } from "../seed/plans";
import { alignIndexes } from "../tenancy/indexes";
import { runAsTenant } from "../tenancy/context";

/**
 * Planes de suscripción (plan SaaS F2): siembra el catálogo y asigna un plan a
 * las empresas que aún no tienen. Las que ya tienen no se tocan, así que se
 * puede correr las veces que haga falta.
 *
 *   npm run migrate:plans --workspace @tekzaya/api -- --plan pro
 */

const { values: args } = parseArgs({ options: { plan: { type: "string", default: "pro" } } });
const plan = args.plan as PlanCode;
if (!PLAN_CODES.includes(plan)) throw new Error(`Plan desconocido «${plan}»: usa ${PLAN_CODES.join(", ")}`);

async function main(): Promise<void> {
  console.log(`Conectando a ${env.MONGODB_URI}`);
  await mongoose.connect(env.MONGODB_URI, { autoIndex: false });

  console.log("Catálogo de planes…");
  await seedPlans();
  await alignIndexes(console.log);

  const pending = await Tenant.find({ planId: null, deletedAt: null }).select("slug").lean();
  for (const tenant of pending) {
    const agents = await runAsTenant(tenant._id, async () => await User.countDocuments(AGENT_FILTER));
    await assignPlan(tenant._id, plan, { seats: agents });
    console.log(`  ${tenant.slug}: plan ${plan}, ${agents} técnicos`);
  }
  const done = pending.length === 1 ? "1 empresa con plan" : `${pending.length} empresas con plan`;
  console.log(pending.length ? `Listo: ${done}.` : "Todas las empresas ya tenían plan.");

  await mongoose.disconnect();
}

main().catch((error: unknown) => {
  console.error("La migración falló:", error);
  process.exit(1);
});
