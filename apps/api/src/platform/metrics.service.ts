import {
  DAY_MS,
  GB,
  limitFor,
  type Entitlements,
  type HealthLevel,
  type LimitKey,
  type MrrMonth,
  type PlatformKpis,
  type PlatformOverview,
  type TenantRow,
} from "@tekzaya/shared";
import type { Types } from "mongoose";
import { Invoice, Plan, SubscriptionEvent, type InvoiceDoc } from "../models/billing.models";
import { Asset } from "../models/maintenance.models";
import { TenantUsageDaily } from "../models/platform.models";
import { Ticket } from "../models/ticket.model";
import { Tenant, type TenantDoc } from "../models/tenant.model";
import { User } from "../models/user.model";
import { WorkOrder } from "../models/maintenance.models";
import { entitlementsOf } from "../modules/billing/entitlements";
import { AGENT_FILTER } from "../modules/billing/usage";
import { formatInvoiceNumber, UNPAID_INVOICE_STATUSES } from "@tekzaya/shared";

/**
 * Indicadores de la consola (plan SaaS §8.2 y §8.3). El MRR sale del historial
 * de eventos de suscripción, que solo crece; el uso, de las filas diarias de
 * `tenant_usage_daily`. Nada recorre los tickets de todas las empresas al
 * abrir la pantalla. Todo corre en `runAsPlatform`.
 */

const monthKey = (date: Date) => date.toISOString().slice(0, 7);
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

function startOfMonth(date: Date, offset = 0): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
}

/** Lunes de la semana (UTC) de un día `2026-11-23`. */
function weekOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  const shift = (date.getUTCDay() + 6) % 7;
  return dayKey(new Date(date.getTime() - shift * DAY_MS));
}

type EventRow = { tenantId: Types.ObjectId; type: string; at: Date; mrrAfter: number; meta?: { fromTrial?: boolean } };

async function loadEvents(): Promise<EventRow[]> {
  return SubscriptionEvent.find({}).sort({ at: 1, _id: 1 }).select("tenantId type at mrrAfter meta").lean<EventRow[]>();
}

/**
 * El MRR de cada empresa en una fecha: el `mrrAfter` de su último evento. Se usa
 * el valor anterior real, no el `mrrBefore` guardado, para clasificar cada
 * cambio: así un evento mal anotado no descuadra las cuentas.
 */
export function mrrStateAt(events: readonly EventRow[], until: Date): Map<string, number> {
  const state = new Map<string, number>();
  for (const event of events) {
    if (event.at >= until) break;
    state.set(String(event.tenantId), event.mrrAfter ?? 0);
  }
  return state;
}

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

export function mrrByMonth(events: readonly EventRow[], now: Date, months = 12): MrrMonth[] {
  const firstMonth = startOfMonth(now, -(months - 1));
  const state = mrrStateAt(events, firstMonth);
  const rows: MrrMonth[] = [];
  let index = events.findIndex((event) => event.at >= firstMonth);
  if (index === -1) index = events.length;

  for (let m = 0; m < months; m++) {
    const end = startOfMonth(firstMonth, m + 1);
    const row: MrrMonth = { month: monthKey(startOfMonth(firstMonth, m)), mrr: 0, new: 0, expansion: 0, contraction: 0, churn: 0, signups: 0, cancellations: 0 };
    for (; index < events.length && events[index]!.at < end; index++) {
      const event = events[index]!;
      const key = String(event.tenantId);
      const before = state.get(key) ?? 0;
      const after = event.mrrAfter ?? 0;
      state.set(key, after);
      if (before === 0 && after > 0) {
        row.new += after;
        row.signups++;
      } else if (before > 0 && after === 0) {
        row.churn -= before;
        row.cancellations++;
      } else if (after > before) row.expansion += after - before;
      else if (after < before) row.contraction -= before - after;
    }
    row.mrr = sum(state.values());
    rows.push(row);
  }
  return rows;
}

export async function computeKpis(now = new Date()): Promise<PlatformKpis> {
  const events = await loadEvents();
  const current = mrrStateAt(events, new Date(now.getTime() + 1));
  const monthStart = startOfMonth(now);
  const atMonthStart = mrrStateAt(events, monthStart);
  const mrr = sum(current.values());
  const paying = [...current.values()].filter((value) => value > 0).length;

  // Pruebas que terminaron en 90 días: pagaron o vencieron sin pagar.
  const since = new Date(now.getTime() - 90 * DAY_MS);
  const converted = new Set<string>();
  const ended = new Set<string>();
  for (const event of events) {
    if (event.at < since || event.at > now) continue;
    if (event.type === "created" && event.meta?.fromTrial) converted.add(String(event.tenantId));
    if (event.type === "trial_ended") ended.add(String(event.tenantId));
  }
  const finished = new Set([...converted, ...ended]);

  const customersAtStart = [...atMonthStart.values()].filter((value) => value > 0).length;
  const canceledThisMonth = new Set(
    events.filter((event) => event.type === "canceled" && event.at >= monthStart && event.at <= now).map((event) => String(event.tenantId)),
  ).size;

  const weekAhead = new Date(now.getTime() + 7 * DAY_MS);
  const [trialing, trialsEndingThisWeek, agents, requesters, activeUsers30] = await Promise.all([
    Tenant.countDocuments({ status: "trialing", deletedAt: null }),
    Tenant.countDocuments({ status: "trialing", deletedAt: null, trialEndsAt: { $gte: now, $lte: weekAhead } }),
    User.countDocuments(AGENT_FILTER),
    User.countDocuments({ role: "requester", status: { $ne: "disabled" } }),
    User.countDocuments({ status: "active", lastLoginAt: { $gte: new Date(now.getTime() - 30 * DAY_MS) } }),
  ]);

  return {
    mrr,
    mrrPreviousMonth: sum(atMonthStart.values()),
    arr: mrr * 12,
    payingCustomers: paying,
    trialing,
    trialsEndingThisWeek,
    trialConversion: finished.size ? converted.size / finished.size : null,
    churn: customersAtStart ? canceledThisMonth / customersAtStart : null,
    arpa: paying ? Math.round(mrr / paying) : 0,
    agents,
    requesters,
    activeUsers30,
  };
}

// ── Uso y salud por empresa ───────────────────────────────────

type Snapshot = {
  tenantId: Types.ObjectId;
  day: string;
  agents: number;
  requesters: number;
  activeUsers1: number;
  activeUsers30: number;
  ticketsCreated: number;
  workOrdersCreated: number;
  assets: number;
  storageBytes: number;
  aiActions: number;
};

async function snapshotsSince(days: number, now: Date, tenantId?: Types.ObjectId): Promise<Snapshot[]> {
  const from = dayKey(new Date(now.getTime() - days * DAY_MS));
  return TenantUsageDaily.find({ day: { $gte: from }, ...(tenantId ? { tenantId } : {}) })
    .sort({ day: 1 })
    .lean<Snapshot[]>();
}

const LIMIT_LABEL: Partial<Record<LimitKey, string>> = {
  agents: "técnicos",
  assets: "activos",
  storage: "almacenamiento",
  aiActions: "acciones de IA",
};

/** Uso frente a los límites según la última fila diaria de la empresa. */
async function limitRows(tenantId: Types.ObjectId, last: Snapshot | undefined, known?: Entitlements) {
  if (!last) return [];
  const ent = known ?? (await entitlementsOf(tenantId));
  const used: Partial<Record<LimitKey, number>> = {
    agents: last.agents,
    assets: last.assets,
    storage: last.storageBytes,
    aiActions: last.aiActions,
  };
  return (Object.keys(used) as LimitKey[]).map((key) => ({
    key,
    label: LIMIT_LABEL[key]!,
    used: used[key]!,
    limit: limitFor(key, ent, last.agents),
  }));
}

/**
 * Salud del cliente (§8.2): roja con un pago pendiente o sin actividad en 14
 * días; ámbar si cada vez entra menos gente o llegó a un límite. Sirve para
 * anticipar bajas.
 */
export function healthOf(
  tenant: Pick<TenantDoc, "status" | "createdAt">,
  snapshots: readonly Snapshot[],
  limits: readonly { label: string; used: number; limit: number | null }[],
  now: Date,
): { health: HealthLevel; reasons: string[] } {
  const red: string[] = [];
  const amber: string[] = [];
  if (tenant.status === "canceled") return { health: "red", reasons: ["Dio de baja su suscripción"] };
  if (tenant.status === "past_due" || tenant.status === "suspended") red.push("Pago pendiente");

  const recent = (days: number, offset = 0) => {
    const from = dayKey(new Date(now.getTime() - (days + offset) * DAY_MS));
    const to = dayKey(new Date(now.getTime() - offset * DAY_MS));
    return snapshots.filter((row) => row.day > from && row.day <= to);
  };
  const oldEnough = tenant.createdAt && now.getTime() - new Date(tenant.createdAt).getTime() > 14 * DAY_MS;
  const activity = sum(recent(14).map((row) => row.ticketsCreated + row.workOrdersCreated));
  if (oldEnough && snapshots.length && activity === 0) red.push("Sin tickets ni órdenes en 14 días");

  const lastWeek = sum(recent(7).map((row) => row.activeUsers1));
  const weekBefore = sum(recent(7, 7).map((row) => row.activeUsers1));
  if (weekBefore >= 5 && lastWeek < weekBefore * 0.6) amber.push("Cada vez entra menos gente");

  for (const row of limits) {
    if (row.limit !== null && row.limit > 0 && row.used >= row.limit) amber.push(`Llegó al límite de ${row.label}`);
  }

  if (red.length) return { health: "red", reasons: [...red, ...amber] };
  if (amber.length) return { health: "amber", reasons: amber };
  return { health: "green", reasons: [] };
}

export interface TenantRowsOptions {
  id?: Types.ObjectId;
  q?: string;
  plan?: string;
  status?: string;
  since?: Date;
}

export async function tenantRows(options: TenantRowsOptions = {}, now = new Date()): Promise<TenantRow[]> {
  const filter: Record<string, unknown> = { deletedAt: null };
  if (options.id) filter._id = options.id;
  if (options.status) filter.status = options.status;
  if (options.since) filter.createdAt = { $gte: options.since };
  if (options.q) {
    const pattern = new RegExp(options.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: pattern }, { slug: pattern }];
  }
  const [tenants, plans, events, userCounts, assetCounts, lastLogins, snapshots] = await Promise.all([
    Tenant.find(filter).sort({ createdAt: -1 }).lean<TenantDoc[]>(),
    Plan.find({}).select("code name").lean(),
    loadEvents(),
    // Técnicos con la misma regla que el límite del plan (`AGENT_FILTER`): sin
    // administradores ni supervisores, que tienen su propio tope.
    User.aggregate<{ _id: Types.ObjectId; agents: number; requesters: number }>([
      { $match: { status: { $ne: "disabled" } } },
      {
        $group: {
          _id: "$tenantId",
          agents: {
            $sum: {
              $cond: [
                { $and: [{ $not: [{ $in: ["$role", AGENT_FILTER.role.$nin] }] }, { $ne: ["$isAreaSupervisor", true] }] },
                1,
                0,
              ],
            },
          },
          requesters: { $sum: { $cond: [{ $eq: ["$role", "requester"] }, 1, 0] } },
        },
      },
    ]),
    Asset.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { status: { $ne: "retired" } } },
      { $group: { _id: "$tenantId", n: { $sum: 1 } } },
    ]),
    User.aggregate<{ _id: Types.ObjectId; at: Date | null }>([{ $group: { _id: "$tenantId", at: { $max: "$lastLoginAt" } } }]),
    snapshotsSince(28, now),
  ]);
  const planById = new Map(plans.map((plan) => [String(plan._id), plan]));
  const mrr = mrrStateAt(events, new Date(now.getTime() + 1));
  const usersOf = (tenantId: Types.ObjectId) => userCounts.find((row) => String(row._id) === String(tenantId));

  const rows: TenantRow[] = [];
  for (const tenant of tenants) {
    const plan = tenant.planId ? planById.get(String(tenant.planId)) : undefined;
    if (options.plan && plan?.code !== options.plan) continue;
    const own = snapshots.filter((row) => String(row.tenantId) === String(tenant._id));
    const ent = await entitlementsOf(tenant._id);
    const limits = await limitRows(tenant._id, own.at(-1), ent);
    const { health, reasons } = healthOf(tenant, own, limits, now);
    rows.push({
      id: String(tenant._id),
      name: tenant.name,
      slug: tenant.slug,
      planCode: plan?.code ?? null,
      planName: plan?.name ?? "Sin plan",
      status: tenant.status ?? "active",
      agents: usersOf(tenant._id)?.agents ?? 0,
      agentLimit: ent.limits.maxAgents,
      requesters: usersOf(tenant._id)?.requesters ?? 0,
      assets: assetCounts.find((row) => String(row._id) === String(tenant._id))?.n ?? 0,
      mrr: mrr.get(String(tenant._id)) ?? 0,
      createdAt: new Date(tenant.createdAt ?? now).toISOString(),
      lastActivityAt: lastLogins.find((row) => String(row._id) === String(tenant._id))?.at?.toISOString() ?? null,
      health,
      healthReasons: reasons,
    });
  }
  return rows;
}


// ── Resumen completo ─────────────────────────────────────────

export async function computeOverview(now = new Date()): Promise<PlatformOverview> {
  const [kpis, events, plans, tenants, snapshots, failed] = await Promise.all([
    computeKpis(now),
    loadEvents(),
    Plan.find({}).select("code name").lean(),
    Tenant.find({ deletedAt: null }).lean<TenantDoc[]>(),
    snapshotsSince(84, now),
    Invoice.find({ status: { $in: [...UNPAID_INVOICE_STATUSES] } }).sort({ issuedAt: -1 }).limit(20).lean<(InvoiceDoc & { tenantId: Types.ObjectId })[]>(),
  ]);
  const tenantById = new Map(tenants.map((tenant) => [String(tenant._id), tenant]));

  const customersByPlan = plans.map((plan) => ({
    plan: plan.name,
    customers: tenants.filter(
      (tenant) => String(tenant.planId) === String(plan._id) && ["active", "trialing", "past_due"].includes(tenant.status ?? "active"),
    ).length,
  }));

  // Embudo de las empresas que se registraron en 90 días (§8.2).
  const since = new Date(now.getTime() - 90 * DAY_MS);
  const registered = tenants.filter((tenant) => tenant.onboarding?.startedAt && tenant.onboarding.startedAt >= since);
  const ids = registered.map((tenant) => tenant._id);
  const [withTicket, withOrder] = await Promise.all([
    Ticket.distinct("tenantId", { tenantId: { $in: ids } }),
    WorkOrder.distinct("tenantId", { tenantId: { $in: ids } }),
  ]);
  // También cuenta lo que registran las instantáneas (las empresas de ejemplo no tienen tickets reales).
  const busy = snapshots.filter((row) => row.ticketsCreated + row.workOrdersCreated > 0).map((row) => row.tenantId);
  const used = new Set([...withTicket, ...withOrder, ...busy].map(String));
  const paid = new Set(events.filter((event) => event.type === "created" && event.meta?.fromTrial).map((event) => String(event.tenantId)));
  const funnel = [
    { step: "Registro", tenants: registered.length },
    { step: "Asistente completado", tenants: registered.filter((tenant) => tenant.onboarding?.completedAt).length },
    { step: "Primer ticket u OT", tenants: registered.filter((tenant) => used.has(String(tenant._id))).length },
    { step: "Pago", tenants: registered.filter((tenant) => paid.has(String(tenant._id))).length },
  ];

  const byDay = new Map<string, { daily: number; monthly: number }>();
  const byWeek = new Map<string, { tickets: number; workOrders: number }>();
  for (const row of snapshots) {
    const day = byDay.get(row.day) ?? { daily: 0, monthly: 0 };
    day.daily += row.activeUsers1;
    day.monthly += row.activeUsers30;
    byDay.set(row.day, day);
    const week = byWeek.get(weekOf(row.day)) ?? { tickets: 0, workOrders: 0 };
    week.tickets += row.ticketsCreated;
    week.workOrders += row.workOrdersCreated;
    byWeek.set(weekOf(row.day), week);
  }
  const last30 = dayKey(new Date(now.getTime() - 30 * DAY_MS));

  // Clientes cerca del límite: oportunidades de mejora de plan.
  const nearLimit: PlatformOverview["nearLimit"] = [];
  for (const tenant of tenants) {
    if (tenant.status === "canceled") continue;
    const last = snapshots.filter((row) => String(row.tenantId) === String(tenant._id)).at(-1);
    for (const row of await limitRows(tenant._id, last)) {
      if (row.limit !== null && row.limit > 0 && row.used / row.limit >= 0.8) {
        nearLimit.push({
          tenantId: String(tenant._id),
          name: tenant.name,
          slug: tenant.slug,
          label: row.label,
          used: row.key === "storage" ? Math.round((row.used / GB) * 10) / 10 : row.used,
          limit: row.key === "storage" ? Math.round((row.limit / GB) * 10) / 10 : row.limit,
        });
      }
    }
  }
  nearLimit.sort((a, b) => b.used / b.limit - a.used / a.limit);

  return {
    kpis,
    mrrByMonth: mrrByMonth(events, now),
    customersByPlan,
    funnel,
    activeUsers: [...byDay.entries()].filter(([day]) => day > last30).map(([day, value]) => ({ day, ...value })),
    volume: [...byWeek.entries()].filter(([week]) => week !== weekOf(dayKey(now))).map(([week, value]) => ({ week, ...value })),
    nearLimit: nearLimit.slice(0, 12),
    failedPayments: failed.flatMap((invoice) => {
      const tenant = tenantById.get(String(invoice.tenantId));
      return tenant
        ? [{
            tenantId: String(tenant._id),
            name: tenant.name,
            slug: tenant.slug,
            invoice: formatInvoiceNumber(invoice.number),
            total: invoice.total,
            issuedAt: invoice.issuedAt.toISOString(),
          }]
        : [];
    }),
  };
}

export { limitRows, snapshotsSince, weekOf, dayKey, loadEvents };
export type { Snapshot };
