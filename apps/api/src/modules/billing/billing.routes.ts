import { PLAN_CODES, type BillingOverview, type PlanDefinition } from "@tekzaya/shared";
import { Router } from "express";
import { requireAdmin } from "../../middleware/auth";
import { Plan } from "../../models/billing.models";
import { currentEntitlements } from "./entitlements";
import { currentSubscription } from "./subscription.service";
import { usageSummary } from "./usage";

const router = Router();

/**
 * Administración → Plan y facturación (plan SaaS §4.5): plan actual, uso frente
 * a límites y el catálogo para comparar. La facturación es del administrador de
 * la empresa; el cambio de plan con pago llega con el cobro simulado (F4).
 */
router.get("/billing", requireAdmin, async (_req, res) => {
  const ent = await currentEntitlements();
  const [usage, subscription, plans] = await Promise.all([
    usageSummary(ent),
    currentSubscription(),
    Plan.find({ isPublic: true, isActive: true }).select("-_id -__v -createdAt -updatedAt").lean<PlanDefinition[]>(),
  ]);
  plans.sort((a, b) => PLAN_CODES.indexOf(a.code) - PLAN_CODES.indexOf(b.code));

  const body: BillingOverview = { entitlements: ent, subscription, usage, plans, billingMode: "simulated" };
  res.json(body);
});

export default router;
