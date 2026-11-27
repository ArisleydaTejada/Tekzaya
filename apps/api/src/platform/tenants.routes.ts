import {
  advanceClockInput,
  changePlanInput,
  DAY_MS,
  extendTrialInput,
  HEALTH_LABELS,
  impersonateInput,
  limitsOverride,
  noteInput,
  tenantListQuery,
  formatUsd,
  type BillingInterval,
  type ImpersonateInput,
  type PlanDefinition,
  type TenantDetail,
  type TenantListQuery,
  type TenantRow,
} from "@tekzaya/shared";
import { createHash, randomBytes } from "node:crypto";
import { Router, type Response } from "express";
import type { Types } from "mongoose";
import { tenantWebUrl } from "../config/env";
import { AppError } from "../middleware/errors";
import { validateBody, validateQuery } from "../middleware/validate";
import { Invoice, Plan, Subscription, SubscriptionEvent, type InvoiceDoc } from "../models/billing.models";
import { ImpersonationToken, TenantNote } from "../models/platform.models";
import { Tenant, type TenantDoc } from "../models/tenant.model";
import { User } from "../models/user.model";
import { advanceBillingClock, advanceToNextRenewal, endTrialNow, failNextRenewal, markPaidByTransfer } from "../modules/billing/demo.service";
import { currentEntitlements, invalidatePlanCache } from "../modules/billing/entitlements";
import { refundInvoice, toInvoiceView } from "../modules/billing/payments.service";
import { assignPlan, unitAmountOf } from "../modules/billing/subscription.service";
import { supervisorUsage, usageSummary } from "../modules/billing/usage";
import { runAsTenant } from "../tenancy/context";
import { invalidateTenantCache } from "../tenancy/resolveTenant";
import { snapshotsSince, tenantRows, weekOf } from "./metrics.service";
import { audit, requirePermission, routeId } from "./session";

/**
 * Consola → Clientes y su detalle (plan SaaS §8.2, pantallas 2 y 3). Toda
 * acción que cambia algo queda en `platform_audit_log` (§8.1).
 */

const router = Router();

async function loadTenant(id: string): Promise<TenantDoc> {
  const tenant = /^[a-f0-9]{24}$/i.test(id) ? await Tenant.findOne({ _id: id, deletedAt: null }).lean<TenantDoc>() : null;
  if (!tenant) throw new AppError(404, "not_found", "Ese cliente no existe");
  return tenant;
}

function rowsQuery(query: TenantListQuery) {
  return {
    ...(query.q ? { q: query.q } : {}),
    ...(query.plan ? { plan: query.plan } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.since ? { since: new Date(query.since) } : {}),
  };
}

router.get("/tenants", validateQuery(tenantListQuery), async (_req, res) => {
  res.json(await tenantRows(rowsQuery(res.locals.query as TenantListQuery)));
});

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",;\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** La misma tabla en CSV; con BOM para que Excel lea bien las tildes. */
router.get("/tenants.csv", validateQuery(tenantListQuery), async (_req, res) => {
  const rows: TenantRow[] = await tenantRows(rowsQuery(res.locals.query as TenantListQuery));
  const header = ["Empresa", "Subdominio", "Plan", "Estado", "Técnicos", "Límite de técnicos", "Solicitantes", "Activos", "MRR (USD)", "Alta", "Último acceso", "Salud"];
  const lines = rows.map((row) =>
    [
      row.name,
      row.slug,
      row.planName,
      row.status,
      row.agents,
      row.agentLimit ?? "sin límite",
      row.requesters,
      row.assets,
      (row.mrr / 100).toFixed(2),
      row.createdAt.slice(0, 10),
      row.lastActivityAt?.slice(0, 10) ?? "",
      HEALTH_LABELS[row.health],
    ]
      .map(csvCell)
      .join(","),
  );
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="tekzaya-clientes-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`﻿${[header.join(","), ...lines].join("\n")}`);
});

function eventDetail(event: { type: string; mrrBefore?: number | null; mrrAfter?: number | null; meta?: Record<string, unknown> | null }): string {
  const parts: string[] = [];
  const meta = event.meta ?? {};
  if (typeof meta.planCode === "string") parts.push(`plan ${meta.planCode}`);
  if (typeof meta.interval === "string") parts.push(meta.interval === "year" ? "anual" : "mensual");
  if (typeof meta.invoice === "string") parts.push(meta.invoice);
  if (typeof meta.reason === "string") parts.push(meta.reason);
  if (meta.fromTrial) parts.push("tras la prueba");
  if (meta.operator) parts.push(`por ${String(meta.operator)}`);
  if ((event.mrrBefore ?? 0) !== (event.mrrAfter ?? 0)) parts.push(`MRR ${formatUsd(event.mrrBefore ?? 0)} → ${formatUsd(event.mrrAfter ?? 0)}`);
  return parts.join(" · ");
}

router.get("/tenants/:id", async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const [row] = await tenantRows({ id: tenant._id });
  if (!row) throw new AppError(404, "not_found", "Ese cliente no existe");

  const [notes, snapshots] = await Promise.all([
    TenantNote.find({ tenantId: tenant._id }).sort({ at: -1 }).lean(),
    snapshotsSince(84, new Date(), tenant._id),
  ]);

  const body = await runAsTenant(tenant._id, async () => {
    const [admins, users, sub, events, invoices, ent] = await Promise.all([
      User.find({ role: "admin", status: "active" }).select("name email lastLoginAt").lean(),
      User.find({ status: "active" }).select("name email role").sort({ name: 1 }).limit(300).lean(),
      Subscription.findOne({}).lean(),
      SubscriptionEvent.find({}).sort({ at: -1 }).limit(60).lean(),
      Invoice.find({}).sort({ number: -1 }).limit(50).lean<InvoiceDoc[]>(),
      currentEntitlements(),
    ]);
    const plan = sub ? await Plan.findById(sub.planId).lean<PlanDefinition>() : null;
    const [usage, supervisors] = await Promise.all([usageSummary(ent), supervisorUsage(ent)]);
    return { admins, users, sub, plan, events, invoices, usage, supervisors };
  });

  const weeks = new Map<string, { tickets: number; workOrders: number; activeUsers: number }>();
  for (const snap of snapshots) {
    const week = weeks.get(weekOf(snap.day)) ?? { tickets: 0, workOrders: 0, activeUsers: 0 };
    week.tickets += snap.ticketsCreated;
    week.workOrders += snap.workOrdersCreated;
    week.activeUsers = Math.max(week.activeUsers, snap.activeUsers30);
    weeks.set(weekOf(snap.day), week);
  }

  const detail: TenantDetail = {
    tenant: {
      ...row,
      timezone: tenant.timezone,
      trialEndsAt: tenant.trialEndsAt?.toISOString() ?? null,
      billingClockOffsetDays: tenant.billingClockOffsetDays ?? 0,
      limitsOverride: (tenant.limitsOverride as TenantDetail["tenant"]["limitsOverride"]) ?? null,
    },
    admins: body.admins.map((user) => ({
      id: String(user._id),
      name: user.name,
      email: user.email,
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    })),
    users: body.users.map((user) => ({ id: String(user._id), name: user.name, email: user.email, role: user.role ?? "employee" })),
    subscription:
      body.sub && body.plan
        ? {
            planCode: body.plan.code,
            interval: (body.sub.interval ?? "month") as BillingInterval,
            status: body.sub.status,
            currentPeriodEnd: body.sub.currentPeriodEnd?.toISOString() ?? null,
            cancelAtPeriodEnd: body.sub.cancelAtPeriodEnd ?? false,
            unitAmount: unitAmountOf(body.sub, body.plan),
          }
        : null,
    events: body.events.map((event) => ({
      type: event.type,
      at: event.at.toISOString(),
      mrrBefore: event.mrrBefore ?? 0,
      mrrAfter: event.mrrAfter ?? 0,
      detail: eventDetail(event),
    })),
    usage: body.usage.map((usage) => ({ key: usage.key, label: usage.label, used: usage.used, limit: usage.limit })),
    supervisors: body.supervisors,
    activity: [...weeks.entries()].map(([week, value]) => ({ week, ...value })),
    invoices: body.invoices.map(toInvoiceView),
    notes: notes.map((note) => ({ id: String(note._id), author: note.author, body: note.body, at: note.at.toISOString() })),
  };
  res.json(detail);
});

// ── Acciones sobre un cliente ────────────────────────────────

async function respondDetail(res: Response, tenantId: Types.ObjectId): Promise<void> {
  invalidateTenantCache();
  invalidatePlanCache();
  res.json({ ok: true, tenantId: String(tenantId) });
}

/** Cambiar el plan a mano (§8.2): sin cobro, con su evento en el historial. */
router.post("/tenants/:id/plan", requirePermission("billing"), validateBody(changePlanInput), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const { planCode, interval } = req.body as { planCode: PlanDefinition["code"]; interval: BillingInterval };
  const sub = await runAsTenant(tenant._id, () => Subscription.findOne({}).lean());
  if (sub?.status === "trialing") {
    // En prueba solo cambia lo que se prueba; las fechas siguen igual.
    const plan = await Plan.findOne({ code: planCode }).lean();
    if (!plan) throw new AppError(404, "not_found", "Ese plan no existe");
    await runAsTenant(tenant._id, () => Subscription.updateOne({}, { $set: { planId: plan._id, interval } }));
    await Tenant.updateOne({ _id: tenant._id }, { $set: { planId: plan._id } });
  } else {
    await assignPlan(tenant._id, planCode, { status: "active", interval });
  }
  await audit(res, "tenant.plan_changed", `Plan ${planCode} (${interval === "year" ? "anual" : "mensual"})`, tenant);
  await respondDetail(res, tenant._id);
});

/** Excepciones pactadas a mano (`limitsOverride`, §3.1). `null` las quita. */
router.put("/tenants/:id/limits", requirePermission("adjust"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const raw = (req.body as { limitsOverride?: unknown }).limitsOverride ?? null;
  const parsed = raw === null ? null : limitsOverride.parse(raw);
  await Tenant.updateOne({ _id: tenant._id }, parsed ? { $set: { limitsOverride: parsed } } : { $unset: { limitsOverride: 1 } });
  await audit(res, "tenant.limits_changed", parsed ? JSON.stringify(parsed) : "Sin excepciones", tenant);
  await respondDetail(res, tenant._id);
});

router.post("/tenants/:id/extend-trial", requirePermission("adjust"), validateBody(extendTrialInput), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const { days } = req.body as { days: number };
  const sub = await runAsTenant(tenant._id, () => Subscription.findOne({}).lean());
  if (sub?.status !== "trialing" || !sub.trialEndsAt) throw new AppError(409, "not_trialing", "La empresa no está en prueba");
  const until = new Date(sub.trialEndsAt.getTime() + days * DAY_MS);
  await runAsTenant(tenant._id, () => Subscription.updateOne({}, { $set: { trialEndsAt: until, currentPeriodEnd: until, notices: [] } }));
  await Tenant.updateOne({ _id: tenant._id }, { $set: { trialEndsAt: until } });
  await audit(res, "tenant.trial_extended", `Prueba extendida ${days} días`, tenant);
  await respondDetail(res, tenant._id);
});

router.post("/tenants/:id/suspend", requirePermission("suspend"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  if (tenant.status === "suspended") throw new AppError(409, "already_suspended", "La empresa ya está suspendida");
  await Tenant.updateOne({ _id: tenant._id }, { $set: { status: "suspended" } });
  await audit(res, "tenant.suspended", "Suspendida a mano", tenant);
  await respondDetail(res, tenant._id);
});

router.post("/tenants/:id/reactivate", requirePermission("suspend"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const sub = await runAsTenant(tenant._id, () => Subscription.findOne({}).lean());
  const status = sub?.status === "trialing" ? "trialing" : sub?.status === "past_due" ? "past_due" : "active";
  await Tenant.updateOne({ _id: tenant._id }, { $set: { status } });
  await audit(res, "tenant.reactivated", `Reactivada (${status})`, tenant);
  await respondDetail(res, tenant._id);
});

/** Baja lógica (§8.1: solo el dueño). El borrado físico es el job de §10. */
router.delete("/tenants/:id", requirePermission("suspend"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  await Tenant.updateOne({ _id: tenant._id }, { $set: { deletedAt: new Date(), status: "canceled" } });
  await audit(res, "tenant.deleted", "Empresa dada de baja", tenant);
  invalidateTenantCache();
  res.status(204).end();
});

router.post("/tenants/:id/notes", validateBody(noteInput), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const note = await TenantNote.create({
    tenantId: tenant._id,
    authorId: res.locals.operator.id,
    author: res.locals.operator.name,
    body: (req.body as { body: string }).body,
  });
  await audit(res, "tenant.note_added", "Nota interna", tenant);
  res.status(201).json({ id: String(note._id), author: note.author, body: note.body, at: note.at.toISOString() });
});

/**
 * Suplantación (§8.4): un enlace de un solo uso, válido 2 minutos, que la
 * consola abre en el subdominio de la empresa. Ahí se cambia por una sesión de
 * 30 minutos. Por omisión, solo lectura; con escritura, solo el dueño.
 */
router.post("/tenants/:id/impersonate", requirePermission("impersonate"), validateBody(impersonateInput), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const input = req.body as ImpersonateInput;
  if (input.write && res.locals.operator.role !== "owner") {
    throw new AppError(403, "forbidden", "Solo el dueño puede entrar con permiso de escritura");
  }
  const user = /^[a-f0-9]{24}$/i.test(input.userId)
    ? await runAsTenant(tenant._id, () => User.findOne({ _id: input.userId, status: "active" }).select("name email").lean())
    : null;
  if (!user) throw new AppError(404, "not_found", "Esa persona no existe o no está activa");

  const token = randomBytes(32).toString("hex");
  await ImpersonationToken.create({
    tokenHash: createHash("sha256").update(token).digest("hex"),
    operatorId: res.locals.operator.id,
    operatorName: res.locals.operator.name,
    tenantId: tenant._id,
    userId: user._id,
    readOnly: !input.write,
    reason: input.reason,
    expiresAt: new Date(Date.now() + 2 * 60_000),
  });
  await audit(
    res,
    "tenant.impersonated",
    `Como ${user.name} <${user.email}> (${input.write ? "con escritura" : "solo lectura"}). Motivo: ${input.reason}`,
    tenant,
    { userId: String(user._id), write: input.write },
  );
  res.status(201).json({ url: `${tenantWebUrl(tenant.slug)}/suplantar?token=${token}` });
});

// ── Facturas y controles de la demostración de un cliente ────

router.post("/tenants/:id/invoices/:number/mark-paid", requirePermission("billing"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const result = await runAsTenant(tenant._id, () => markPaidByTransfer(routeId(req, "number")));
  await audit(res, "invoice.marked_paid", result, tenant);
  invalidateTenantCache();
  res.json({ result });
});

router.post("/tenants/:id/invoices/:number/refund", requirePermission("billing"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const invoice = await runAsTenant(tenant._id, () => refundInvoice(routeId(req, "number")));
  await audit(res, "invoice.refunded", `${invoice.number} por ${formatUsd(invoice.total)}`, tenant);
  res.json({ result: `${invoice.number} reembolsada` });
});

const DEMO_ACTIONS = ["advance-clock", "next-renewal", "end-trial", "fail-next-renewal"] as const;

router.post("/tenants/:id/demo/:action", requirePermission("demo"), async (req, res) => {
  const tenant = await loadTenant(routeId(req));
  const action = routeId(req, "action");
  if (!(DEMO_ACTIONS as readonly string[]).includes(action)) throw new AppError(404, "not_found", "Ese control no existe");
  const result = await runAsTenant(tenant._id, () => {
    if (action === "advance-clock") return advanceBillingClock(advanceClockInput.parse(req.body).days);
    if (action === "next-renewal") return advanceToNextRenewal();
    if (action === "end-trial") return endTrialNow();
    return failNextRenewal();
  });
  await audit(res, `demo.${action}`, result, tenant);
  invalidateTenantCache();
  res.json({ result });
});

export default router;
