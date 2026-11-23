import {
  createOperatorInput,
  PLAN_CODES,
  PLATFORM_ROLES,
  priceFor,
  updateCatalogPlanInput,
  type AuditEntryView,
  type BillingInterval,
  type CreateOperatorInput,
  type PlanCode,
  type PlanDefinition,
  type PlatformInvoiceRow,
  type PlatformPlan,
  type SubscriptionRow,
  type SystemStatus,
  type UpdateCatalogPlanInput,
} from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import { Router } from "express";
import type { Types } from "mongoose";
import { AppError } from "../middleware/errors";
import { validateBody } from "../middleware/validate";
import { Invoice, Plan, Subscription, UsageCounter, type InvoiceDoc } from "../models/billing.models";
import { JobRun, PlatformAudit, PlatformUser, TenantUsageDaily } from "../models/platform.models";
import { Attachment } from "../models/support.models";
import { Tenant, type TenantDoc } from "../models/tenant.model";
import { invalidatePlanCache } from "../modules/billing/entitlements";
import { toInvoiceView } from "../modules/billing/payments.service";
import { toMonthly, unitAmountOf } from "../modules/billing/subscription.service";
import { currentPeriod } from "../modules/billing/usage";
import { operatorView } from "./auth.routes";
import { clearDemoHistory, generateDemoHistory } from "./history";
import { computeOverview } from "./metrics.service";
import { audit, requirePermission, routeId } from "./session";
import { runPlatformSnapshot } from "./snapshot";

/** Consola de plataforma (plan SaaS §8.2): pantallas 1 y 4 a 8, y los operadores. */
const router = Router();

/** Lo que lee la lista de suscripciones; `tenantId` lo pone el plugin de empresa. */
interface InferredSubscription {
  planId: Types.ObjectId;
  interval?: BillingInterval | null;
  status: SubscriptionRow["status"];
  unitAmount?: number | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean | null;
}

function planCodeOf(value: string): PlanCode {
  const code = PLAN_CODES.find((item) => item === value);
  if (!code) throw new AppError(404, "not_found", "Ese plan no existe");
  return code;
}

router.get("/overview", async (_req, res) => {
  res.json(await computeOverview());
});

async function tenantsById(ids: readonly unknown[]): Promise<Map<string, TenantDoc>> {
  const tenants = await Tenant.find({ _id: { $in: ids } }).lean<TenantDoc[]>();
  return new Map(tenants.map((tenant) => [String(tenant._id), tenant]));
}

// ── Suscripciones (pantalla 4) ───────────────────────────────

router.get("/subscriptions", async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const renewingDays = Number(req.query.renewingDays) || 0;
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  if (renewingDays > 0) filter.currentPeriodEnd = { $gte: new Date(), $lte: new Date(Date.now() + renewingDays * 86_400_000) };

  // `tenantId` lo pone el plugin de empresa: el tipo inferido del esquema no lo trae.
  const subs = await Subscription.find(filter)
    .sort({ currentPeriodEnd: 1 })
    .lean<(InferredSubscription & { tenantId: Types.ObjectId })[]>();
  const [plans, tenants] = await Promise.all([Plan.find({}).lean<(PlanDefinition & { _id: Types.ObjectId })[]>(), tenantsById(subs.map((sub) => sub.tenantId))]);
  const rows: SubscriptionRow[] = subs.flatMap((sub) => {
    const tenant = tenants.get(String(sub.tenantId));
    const plan = plans.find((item) => String(item._id) === String(sub.planId));
    if (!tenant || tenant.deletedAt || !plan) return [];
    const interval = (sub.interval ?? "month") as BillingInterval;
    return [{
      tenantId: String(tenant._id),
      name: tenant.name,
      slug: tenant.slug,
      planCode: plan.code,
      interval,
      status: sub.status,
      currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd ?? false,
      mrr: sub.status === "active" ? toMonthly(unitAmountOf(sub, plan), interval) : 0,
    }];
  });
  res.json(rows);
});

// ── Planes (pantalla 5) ──────────────────────────────────────

router.get("/plans", async (_req, res) => {
  const plans = await Plan.find({}).select("-__v -createdAt -updatedAt").lean<(PlanDefinition & { _id: Types.ObjectId })[]>();
  const counts = await Tenant.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { deletedAt: null, status: { $in: ["active", "trialing", "past_due"] } } },
    { $group: { _id: "$planId", n: { $sum: 1 } } },
  ]);
  plans.sort((a, b) => PLAN_CODES.indexOf(a.code) - PLAN_CODES.indexOf(b.code));
  const body: PlatformPlan[] = plans.map(({ _id, ...plan }) => ({
    ...plan,
    customers: counts.find((row) => String(row._id) === String(_id))?.n ?? 0,
  }));
  res.json(body);
});

/**
 * Editar un plan del catálogo. Un precio nuevo vale para las altas desde hoy: los
 * clientes actuales siguen con el suyo (*grandfathering*) hasta que se les aplique.
 */
router.put("/plans/:code", requirePermission("plans"), validateBody(updateCatalogPlanInput), async (req, res) => {
  const code = planCodeOf(routeId(req, "code"));
  const input = req.body as UpdateCatalogPlanInput;
  const updated = await Plan.findOneAndUpdate({ code }, { $set: input }, { returnDocument: "after" }).lean();
  if (!updated) throw new AppError(404, "not_found", "Ese plan no existe");
  invalidatePlanCache();
  await audit(res, "plan.updated", `Plan ${code}: ${input.prices.map((price) => `${price.interval} ${price.amount / 100}`).join(", ")}`);
  res.json({ ok: true });
});

/** Pasar a los clientes actuales al precio de hoy del catálogo. */
router.post("/plans/:code/apply-price", requirePermission("plans"), async (req, res) => {
  const code = planCodeOf(routeId(req, "code"));
  const plan = await Plan.findOne({ code }).lean<PlanDefinition & { _id: Types.ObjectId }>();
  if (!plan) throw new AppError(404, "not_found", "Ese plan no existe");
  let changed = 0;
  for (const interval of ["month", "year"] as const) {
    const result = await Subscription.updateMany(
      { planId: plan._id, interval, status: { $ne: "canceled" } },
      { $set: { unitAmount: priceFor(plan, interval) } },
    );
    changed += result.modifiedCount;
  }
  await audit(res, "plan.price_applied", `Plan ${code}: precio actual aplicado a ${changed} suscripciones`);
  res.json({ changed });
});

// ── Facturación (pantalla 6) ─────────────────────────────────

router.get("/invoices", async (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  const invoices = await Invoice.find(filter)
    .sort({ issuedAt: -1 })
    .limit(300)
    .lean<(InvoiceDoc & { tenantId: Types.ObjectId })[]>();
  const tenants = await tenantsById(invoices.map((invoice) => invoice.tenantId));
  const rows: PlatformInvoiceRow[] = invoices.flatMap((invoice) => {
    const tenant = tenants.get(String(invoice.tenantId));
    return tenant ? [{ ...toInvoiceView(invoice), tenantId: String(tenant._id), tenantName: tenant.name, tenantSlug: tenant.slug }] : [];
  });
  res.json(rows);
});

// ── Auditoría (pantalla 7) ───────────────────────────────────

router.get("/audit", async (req, res) => {
  const filter: Record<string, unknown> = {};
  if (typeof req.query.operator === "string" && req.query.operator) filter.operatorEmail = req.query.operator;
  if (typeof req.query.action === "string" && req.query.action) filter.action = { $regex: `^${req.query.action.replace(/[^a-z._]/g, "")}` };
  if (typeof req.query.tenant === "string" && req.query.tenant) filter.tenantSlug = req.query.tenant;
  const entries = await PlatformAudit.find(filter).sort({ at: -1 }).limit(300).lean();
  const body: AuditEntryView[] = entries.map((entry) => ({
    id: String(entry._id),
    at: entry.at.toISOString(),
    operator: entry.operatorEmail,
    action: entry.action,
    tenant: entry.tenantSlug ?? null,
    detail: entry.detail ?? "",
  }));
  res.json(body);
});

// ── Sistema (pantalla 8) ─────────────────────────────────────

const JOB_NAMES = ["sla", "ciclo-de-vida", "disponibilidad", "preventivos", "alertas-de-equipos", "facturacion", "instantaneas-de-uso"];

router.get("/system", async (_req, res) => {
  const [runs, ai, storage, tenants, last] = await Promise.all([
    JobRun.find({}).lean(),
    UsageCounter.aggregate<{ total: number }>([{ $match: { period: currentPeriod() } }, { $group: { _id: null, total: { $sum: "$aiActions" } } }]),
    Attachment.aggregate<{ total: number }>([{ $group: { _id: null, total: { $sum: "$sizeBytes" } } }]),
    Tenant.countDocuments({ deletedAt: null }),
    TenantUsageDaily.findOne({}).sort({ day: -1 }).select("day").lean(),
  ]);
  const body: SystemStatus = {
    jobs: JOB_NAMES.map((name) => {
      const run = runs.find((item) => item._id === name);
      return { name, lastRunAt: run?.lastRunAt?.toISOString() ?? null, ok: run?.ok ?? null, errors: run?.errors ?? [] };
    }),
    aiActionsThisMonth: ai[0]?.total ?? 0,
    storageBytes: storage[0]?.total ?? 0,
    tenants,
    lastSnapshotDay: last?.day ?? null,
  };
  res.json(body);
});

router.post("/system/snapshot", requirePermission("operators"), async (_req, res) => {
  const result = await runPlatformSnapshot({ days: 2 });
  await audit(res, "system.snapshot", `Instantáneas de ${Object.keys(result).length} empresas`);
  res.json({ result });
});

// ── Historial de demostración (§7.7) ────────────────────────

router.post("/demo/history", requirePermission("demo"), async (_req, res) => {
  const result = await generateDemoHistory();
  await audit(res, "demo.history_generated", `${result.tenants} empresas y ${result.events} eventos de ejemplo`);
  res.json(result);
});

router.delete("/demo/history", requirePermission("demo"), async (_req, res) => {
  const removed = await clearDemoHistory();
  await audit(res, "demo.history_cleared", `${removed} empresas de ejemplo borradas`);
  res.json({ removed });
});

// ── Operadores (solo el dueño) ───────────────────────────────

router.get("/operators", requirePermission("operators"), async (_req, res) => {
  const users = await PlatformUser.find({}).sort({ createdAt: 1 }).lean();
  res.json(users.map(operatorView));
});

router.post("/operators", requirePermission("operators"), validateBody(createOperatorInput), async (req, res) => {
  const input = req.body as CreateOperatorInput;
  if (await PlatformUser.exists({ email: input.email })) throw new AppError(409, "email_taken", "Ya hay un operador con ese correo");
  const user = await PlatformUser.create({
    email: input.email,
    name: input.name,
    role: input.role,
    passwordHash: await bcrypt.hash(input.password, 12),
  });
  await audit(res, "operator.created", `${input.email} (${input.role})`);
  res.status(201).json(operatorView(user.toObject()));
});

router.patch("/operators/:id", requirePermission("operators"), async (req, res) => {
  const id = routeId(req);
  const body = req.body as { status?: unknown; role?: unknown };
  if (id === res.locals.operator.id) throw new AppError(409, "self", "No puedes cambiar tu propio acceso");
  const set: Record<string, unknown> = {};
  if (body.status === "active" || body.status === "disabled") set.status = body.status;
  if (typeof body.role === "string" && (PLATFORM_ROLES as readonly string[]).includes(body.role)) set.role = body.role;
  if (!Object.keys(set).length) throw new AppError(422, "validation_error", "Nada que cambiar");
  const user = await PlatformUser.findByIdAndUpdate(id, { $set: set, $inc: { sessionVersion: 1 } }, { returnDocument: "after" }).lean();
  if (!user) throw new AppError(404, "not_found", "Ese operador no existe");
  await audit(res, "operator.updated", `${user.email}: ${JSON.stringify(set)}`);
  res.json(operatorView(user));
});

/** Teléfono perdido: el próximo inicio de sesión vuelve a configurar los códigos. */
router.post("/operators/:id/reset-2fa", requirePermission("operators"), async (req, res) => {
  const user = await PlatformUser.findByIdAndUpdate(
    routeId(req),
    { $set: { totpEnabled: false, totpLastStep: 0 }, $unset: { totpSecret: 1 }, $inc: { sessionVersion: 1 } },
    { returnDocument: "after" },
  ).lean();
  if (!user) throw new AppError(404, "not_found", "Ese operador no existe");
  await audit(res, "operator.totp_reset", user.email);
  res.json(operatorView(user));
});

export default router;
