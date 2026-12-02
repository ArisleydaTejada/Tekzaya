import { DAY_MS, priceFor, type BillingInterval, type PlanCode, type PlanDefinition } from "@tekzaya/shared";
import type { Types } from "mongoose";
import { Invoice, Plan, Subscription, SubscriptionEvent } from "../models/billing.models";
import { TenantNote, TenantUsageDaily } from "../models/platform.models";
import { Tenant } from "../models/tenant.model";
import { toMonthly } from "../modules/billing/subscription.service";
import { createRandom } from "../seed/random";
import { runAsPlatform, runAsTenant } from "../tenancy/context";
import { invalidateTenantCache } from "../tenancy/resolveTenant";

/**
 * "Generar historial" (plan SaaS §7.7): 12 meses de altas, cambios y bajas en
 * empresas de ejemplo, más 12 semanas de uso, para que las gráficas de la
 * consola tengan algo que contar en la presentación. Las empresas llevan el
 * prefijo `hist-` y no tienen usuarios: nadie puede entrar en ellas. Repetirlo
 * borra las anteriores y genera las mismas (semilla fija).
 */

export const HISTORY_PREFIX = "hist-";

const COMPANIES = [
  "Clínica San Rafael",
  "Hotel Mar Azul",
  "Colegio Los Pinos",
  "Logística Andina",
  "Panificadora del Valle",
  "Constructora Horizonte",
  "Farmacias La Salud",
  "Agroexport Oriente",
  "Universidad Técnica del Norte",
  "Municipio de Villa Real",
  "Textiles Altiplano",
  "Cooperativa El Ahorro",
  "Laboratorio BioVida",
  "Transportes Rápido Sur",
] as const;

const slugOf = (name: string) =>
  HISTORY_PREFIX +
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

export async function clearDemoHistory(): Promise<number> {
  const old = await runAsPlatform(() => Tenant.find({ slug: { $regex: `^${HISTORY_PREFIX}` } }).select("_id").lean());
  const ids = old.map((tenant) => tenant._id);
  if (!ids.length) return 0;
  await runAsPlatform(() =>
    Promise.all([
      Subscription.deleteMany({ tenantId: { $in: ids } }),
      SubscriptionEvent.deleteMany({ tenantId: { $in: ids } }),
      Invoice.deleteMany({ tenantId: { $in: ids } }),
      TenantUsageDaily.deleteMany({ tenantId: { $in: ids } }),
      TenantNote.deleteMany({ tenantId: { $in: ids } }),
      Tenant.deleteMany({ _id: { $in: ids } }),
    ]),
  );
  invalidateTenantCache();
  return ids.length;
}

interface PlannedEvent {
  type: string;
  at: Date;
  mrrBefore: number;
  mrrAfter: number;
  meta: Record<string, unknown>;
}

export async function generateDemoHistory(now = new Date()): Promise<{ tenants: number; events: number }> {
  await clearDemoHistory();
  const random = createRandom(20261123);
  const plans = await runAsPlatform(() => Plan.find({}).lean<(PlanDefinition & { _id: Types.ObjectId })[]>());
  const planOf = (code: PlanCode) => plans.find((plan) => plan.code === code)!;
  const ORDER: PlanCode[] = ["basic", "pro", "enterprise"];
  let eventCount = 0;

  for (const [index, name] of COMPANIES.entries()) {
    // Las primeras, antiguas; las últimas, recientes: así hay altas en todos los meses.
    const ageDays = Math.round(360 - (index / COMPANIES.length) * 345 + random() * 20);
    const start = new Date(now.getTime() - ageDays * DAY_MS);
    let code: PlanCode = random() < 0.35 ? "basic" : random() < 0.8 ? "pro" : "enterprise";
    const interval: BillingInterval = random() < 0.75 ? "month" : "year";
    const monthly = (planCode: PlanCode) => toMonthly(priceFor(planOf(planCode), interval), interval);

    const events: PlannedEvent[] = [{ type: "trial_started", at: start, mrrBefore: 0, mrrAfter: 0, meta: { planCode: "pro" } }];
    const trialEnd = new Date(start.getTime() + 14 * DAY_MS);
    let status: "trialing" | "active" | "past_due" | "canceled" = "trialing";
    let mrr = 0;
    let canceledAt: Date | undefined;

    if (trialEnd <= now) {
      if (random() < 0.8) {
        mrr = monthly(code);
        status = "active";
        events.push({ type: "created", at: trialEnd, mrrBefore: 0, mrrAfter: mrr, meta: { planCode: code, interval, fromTrial: true } });
      } else {
        status = "canceled";
        canceledAt = trialEnd;
        events.push({ type: "trial_ended", at: trialEnd, mrrBefore: 0, mrrAfter: 0, meta: {} });
      }
    }

    // Un cambio posible por mes: mejorar, bajar o irse.
    for (let at = new Date(trialEnd.getTime() + 30 * DAY_MS); status === "active" && at <= now; at = new Date(at.getTime() + 30 * DAY_MS)) {
      const roll = random();
      const position = ORDER.indexOf(code);
      if (roll < 0.08 && position < 2) {
        code = ORDER[position + 1]!;
        events.push({ type: "upgraded", at, mrrBefore: mrr, mrrAfter: monthly(code), meta: { planCode: code } });
        mrr = monthly(code);
      } else if (roll < 0.11 && position > 0) {
        code = ORDER[position - 1]!;
        events.push({ type: "downgraded", at, mrrBefore: mrr, mrrAfter: monthly(code), meta: { planCode: code } });
        mrr = monthly(code);
      } else if (roll < 0.15) {
        events.push({ type: "canceled", at, mrrBefore: mrr, mrrAfter: 0, meta: { planCode: code } });
        status = "canceled";
        canceledAt = at;
        mrr = 0;
      } else {
        events.push({ type: "renewed", at, mrrBefore: mrr, mrrAfter: mrr, meta: {} });
      }
    }
    // Una con un pago pendiente, para que la tabla de pagos fallidos y la salud roja tengan ejemplo.
    if (index === 4 && status === "active") {
      events.push({ type: "payment_failed", at: new Date(now.getTime() - 3 * DAY_MS), mrrBefore: mrr, mrrAfter: 0, meta: {} });
      status = "past_due";
      mrr = 0;
    }

    const plan = planOf(code);
    const doc = new Tenant({
      slug: slugOf(name),
      name,
      status,
      planId: plan._id,
      timezone: "America/La_Paz",
      onboarding: { startedAt: start, ...(random() < 0.85 ? { completedAt: new Date(start.getTime() + DAY_MS) } : {}) },
      ...(status === "trialing" ? { trialEndsAt: trialEnd } : {}),
      ...(status === "past_due" ? { pastDueSince: new Date(now.getTime() - 3 * DAY_MS) } : {}),
      ...(canceledAt ? { canceledAt } : {}),
    }).toObject();
    // Directo a la colección: con `create`, Mongoose pondría la fecha de hoy en `createdAt`.
    await Tenant.collection.insertOne({ ...doc, createdAt: start, updatedAt: now });
    const tenantId = doc._id;

    await runAsTenant(tenantId, async () => {
      await SubscriptionEvent.insertMany(events.map((event) => ({ ...event, tenantId })));
      const periodStart = new Date(now.getTime() - Math.floor(random() * 25) * DAY_MS);
      await Subscription.create({
        planId: plan._id,
        interval,
        unitAmount: priceFor(plan, interval),
        status: status === "canceled" ? "canceled" : status,
        currentPeriodStart: status === "trialing" ? start : periodStart,
        currentPeriodEnd: status === "trialing" ? trialEnd : new Date(periodStart.getTime() + 30 * DAY_MS),
        ...(status === "trialing" ? { trialEndsAt: trialEnd } : {}),
        ...(canceledAt ? { canceledAt } : {}),
        paymentMethod: { brand: "visa", last4: "4242", testCard: "success" },
      });
    });
    eventCount += events.length;

    // 12 semanas de uso para las gráficas y la salud. Una empresa va a menos.
    if (status === "canceled") continue;
    const size = code === "basic" ? 2 + Math.floor(random() * 4) : code === "pro" ? 6 + Math.floor(random() * 25) : 20 + Math.floor(random() * 60);
    const declining = index === 2;
    const rows: Record<string, unknown>[] = [];
    for (let back = 83; back >= 0; back--) {
      const day = new Date(now.getTime() - back * DAY_MS);
      if (day < start) continue;
      const weekend = [0, 6].includes(day.getUTCDay());
      const fade = declining ? Math.max(0.05, back / 83) : 1;
      const active = Math.round(size * (weekend ? 0.2 : 0.75) * fade * (0.8 + random() * 0.4));
      rows.push({
        tenantId,
        day: dayKey(day),
        agents: size,
        requesters: size * 4 + Math.floor(random() * 10),
        activeUsers1: active,
        activeUsers30: Math.round(size * 3.5 * fade),
        ticketsCreated: Math.round(size * (weekend ? 0.1 : 0.7) * fade * random() * 2),
        workOrdersCreated: Math.round(size * (weekend ? 0.05 : 0.25) * fade * random() * 2),
        assets: Math.round(size * (code === "basic" ? 15 : 40)),
        storageBytes: Math.round(size * 0.4 * 1024 ** 3),
        aiActions: code === "basic" ? 0 : Math.round(size * 12 * random()),
      });
    }
    if (rows.length) await runAsPlatform(() => TenantUsageDaily.insertMany(rows));
  }
  invalidateTenantCache();
  return { tenants: COMPANIES.length, events: eventCount };
}
