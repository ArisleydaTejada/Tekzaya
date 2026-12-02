import {
  billingPhase,
  DAY_MS,
  DOWNGRADE_GRACE_DAYS,
  downgradeConflicts,
  EARLY_RENEWAL_DAYS,
  isUnpaidInvoice,
  UNPAID_INVOICE_STATUSES,
  type RenewalView,
  cardBehaviorOf,
  detectCardBrand,
  digitsOnly,
  formatInvoiceNumber,
  formatUsd,
  PAST_DUE_GRACE_DAYS,
  PAST_DUE_SUSPEND_DAYS,
  PAYMENT_DECLINED,
  PLAN_CODES,
  priceFor,
  type BillingAccount,
  type BillingInterval,
  type BillingQuote,
  type CardInput,
  type CheckoutInput,
  type InvoiceLine,
  type InvoiceView,
  type PlanDefinition,
  type PlanLimits,
  type QuoteInput,
  type TestCardBehavior,
  resolveEntitlements,
  type LimitsOverride,
} from "@tekzaya/shared";
import type { Types } from "mongoose";
import { env, isProduction } from "../../config/env";
import { AppError } from "../../middleware/errors";
import {
  Invoice,
  Plan,
  Subscription,
  SubscriptionEvent,
  type InvoiceDoc,
} from "../../models/billing.models";
import { nextNumber } from "../../models/counter.model";
import { Tenant, type TenantDoc } from "../../models/tenant.model";
import { requireTenantId } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";
import { currentEntitlements } from "./entitlements";
import { addInterval, billingNow, billingStateOf } from "./clock";
import { billingGateway, type ChargeKind, type GatewayCard } from "./gateway";
import { notifyBillingAdmins } from "./billingMail";
import { currentSubscription, monthlyRevenue, toMonthly, unitAmountOf } from "./subscription.service";
import { describeExceeded, exceededLimits } from "./overLimit";
import { usageSummary } from "./usage";

export { addInterval, billingNow, billingStateOf };

/**
 * Cobro simulado (plan SaaS F4, §7.4): elegir plan y pagar, prorrateo al cambiar,
 * facturas de demostración, renovaciones, impago y baja. La pasarela decide según
 * la tarjeta de prueba; todo lo demás es lo que haría el webhook de una real.
 */

/** Los controles de demostración se ven fuera de producción, o si se piden a propósito. */
export function demoControlsEnabled(): boolean {
  return env.BILLING_DEMO_CONTROLS ?? !isProduction;
}

/** Modo prueba: la empresa está en su prueba gratis y se le muestra que el cobro es simulado. */
export function inDemoMode(tenant: Pick<TenantDoc, "status">): boolean {
  return tenant.status === "trialing";
}

// ── Vistas ────────────────────────────────────────────────────

export function parseInvoiceNumber(value: string): number | null {
  const match = /^(?:FAC-)?0*(\d{1,9})$/i.exec(value.trim());
  return match ? Number(match[1]) : null;
}

export function toInvoiceView(invoice: InvoiceDoc): InvoiceView {
  return {
    number: formatInvoiceNumber(invoice.number),
    status: invoice.status,
    issuedAt: invoice.issuedAt.toISOString(),
    paidAt: invoice.paidAt?.toISOString() ?? null,
    periodStart: invoice.periodStart?.toISOString() ?? null,
    periodEnd: invoice.periodEnd?.toISOString() ?? null,
    lines: invoice.lines.map(({ description, amount }) => ({ description, amount })),
    total: invoice.total,
    currency: "USD",
    card: invoice.card?.last4 ? { brand: invoice.card.brand ?? "", last4: invoice.card.last4 } : null,
    failureReason: invoice.failureReason ?? null,
  };
}

async function loadTenant(): Promise<TenantDoc> {
  const tenant = await Tenant.findById(requireTenantId("Facturación")).lean<TenantDoc>();
  if (!tenant) throw new AppError(404, "tenant_not_found", "Esta empresa no existe en Tekzaya");
  return tenant;
}

export async function accountView(): Promise<BillingAccount> {
  const tenant = await loadTenant();
  const [view, sub, invoices, hasUnpaid] = await Promise.all([
    currentSubscription(),
    loadSubscription(),
    Invoice.find({}).sort({ number: -1 }).limit(36).lean<InvoiceDoc[]>(),
    Invoice.exists(unpaidFilter),
  ]);
  const graceUntil = tenant.downgradeGrace?.until;
  return {
    subscription: view
      ? {
          ...view,
          paymentMethod: sub?.paymentMethod?.last4
            ? { brand: sub.paymentMethod.brand ?? "", last4: sub.paymentMethod.last4 }
            : null,
          creditCents: sub?.creditCents ?? 0,
          autoRenew: sub?.autoRenew ?? true,
          renewal: await renewalView(tenant, sub, Boolean(hasUnpaid)),
        }
      : null,
    invoices: invoices.map(toInvoiceView),
    state: billingStateOf(tenant),
    downgradeGraceUntil: graceUntil && graceUntil > billingNow(tenant) ? graceUntil.toISOString() : null,
    demoMode: inDemoMode(tenant),
    demoControls: demoControlsEnabled() && inDemoMode(tenant),
  };
}

/** Un plan del catálogo tal como lo lee la base. */
type PlanDoc = PlanDefinition & { _id: Types.ObjectId };

// ── Cotización con prorrateo ──────────────────────────────────

const dayFormat = (timeZone: string) =>
  new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric", timeZone });

function describePlan(plan: Pick<PlanDoc, "name">, interval: BillingInterval): string {
  return `Plan ${plan.name} · ${interval === "year" ? "anual" : "mensual"}`;
}

type SubDoc = NonNullable<Awaited<ReturnType<typeof loadSubscription>>>;

function loadSubscription() {
  return Subscription.findOne({});
}

interface Computed {
  quote: BillingQuote;
  plan: PlanDoc;
  lines: InvoiceLine[];
  creditApplied: number;
  periodStart: Date;
  periodEnd: Date;
  mrrBefore: number;
  mrrAfter: number;
  eventType: "created" | "upgraded" | "downgraded" | "interval_changed";
  /** Límites del plan de antes, si al bajar sobra algo (§4.4). */
  graceLimits: PlanLimits | null;
}

async function compute(input: QuoteInput, tenant: TenantDoc, sub: SubDoc | null, now: Date): Promise<Computed> {
  const plan = await Plan.findOne({ code: input.planCode, isActive: true }).lean<PlanDoc>();
  if (!plan) throw new AppError(404, "not_found", "Ese plan no está disponible");
  if (!plan.prices.some((price) => price.interval === input.interval)) {
    throw new AppError(422, "invalid_interval", `El plan ${plan.name} no tiene facturación ${input.interval === "year" ? "anual" : "mensual"}`);
  }

  const fmt = dayFormat(tenant.timezone);
  const newTotal = priceFor(plan, input.interval);
  const mrrAfter = monthlyRevenue(plan, input.interval);
  const lines: InvoiceLine[] = [];
  let periodStart = now;
  let periodEnd = addInterval(now, input.interval);
  let kind: BillingQuote["kind"] = "new";
  let mrrBefore = 0;
  let eventType: Computed["eventType"] = "created";

  const current = sub?.status === "active" ? await Plan.findById(sub.planId).lean<PlanDoc>() : null;
  if (sub && current && sub.currentPeriodStart && sub.currentPeriodEnd) {
    const interval = (sub.interval ?? "month") as BillingInterval;
    if (current.code === plan.code && interval === input.interval) {
      throw new AppError(409, "same_plan", "Ya tienes ese plan");
    }
    kind = "change";
    const currentAmount = unitAmountOf(sub, current);
    mrrBefore = toMonthly(currentAmount, interval);
    const span = sub.currentPeriodEnd.getTime() - sub.currentPeriodStart.getTime();
    const ratio = span > 0 ? Math.min(1, Math.max(0, (sub.currentPeriodEnd.getTime() - now.getTime()) / span)) : 0;
    const unused = Math.round(currentAmount * ratio);

    if (interval === input.interval) {
      // Mismo período: se paga la diferencia de los días que faltan.
      periodStart = sub.currentPeriodStart;
      periodEnd = sub.currentPeriodEnd;
      lines.push({
        description: `${describePlan(plan, input.interval)} · del ${fmt.format(now)} al ${fmt.format(periodEnd)} (prorrateo)`,
        amount: Math.round(newTotal * ratio),
      });
    } else {
      // Cambiar de mensual a anual (o al revés) abre un período nuevo desde hoy.
      lines.push({
        description: `${describePlan(plan, input.interval)} · del ${fmt.format(periodStart)} al ${fmt.format(periodEnd)}`,
        amount: newTotal,
      });
    }
    if (unused > 0) {
      lines.push({ description: `Crédito por los días no usados de ${describePlan(current, interval)}`, amount: -unused });
    }
    eventType =
      current.code === plan.code
        ? "interval_changed"
        : PLAN_CODES.indexOf(plan.code) > PLAN_CODES.indexOf(current.code)
          ? "upgraded"
          : "downgraded";
  } else {
    lines.push({
      description: `${describePlan(plan, input.interval)} · del ${fmt.format(periodStart)} al ${fmt.format(periodEnd)}`,
      amount: newTotal,
    });
  }

  const credit = sub?.creditCents ?? 0;
  const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
  const creditApplied = subtotal > 0 ? Math.min(credit, subtotal) : 0;
  if (creditApplied > 0) lines.push({ description: "Saldo a favor aplicado", amount: -creditApplied });
  const net = subtotal - creditApplied;

  // Bajar con cosas de sobra: se avisa antes y se dan 14 días (§4.4).
  const ent = await currentEntitlements();
  const { overLimits } = downgradeConflicts(await usageSummary(ent), plan, ent);
  // Ya bloqueada por pasarse del plan: cambiar otra vez de plan no regala otro plazo.
  const graceLimits = overLimits.length && ent.planCode && !tenant.overLimitSince ? ent.limits : null;

  return {
    quote: {
      kind,
      lines,
      total: Math.max(0, net),
      creditAfter: credit - creditApplied + Math.max(0, -net),
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      downgradeGraceDays: graceLimits ? DOWNGRADE_GRACE_DAYS : null,
    },
    plan,
    lines,
    creditApplied,
    periodStart,
    periodEnd,
    mrrBefore,
    mrrAfter,
    eventType,
    graceLimits,
  };
}

export async function quote(input: QuoteInput): Promise<BillingQuote> {
  const tenant = await loadTenant();
  const sub = await loadSubscription();
  return (await compute(input, tenant, sub, billingNow(tenant))).quote;
}

// ── Pagar ─────────────────────────────────────────────────────

interface ResolvedCard {
  gateway: GatewayCard;
  saved: { brand: string; last4: string; testCard: TestCardBehavior };
}

/**
 * La tarjeta del formulario, o la guardada si no se escribe ninguna. Las de
 * prueba deciden lo que hace la pasarela simulada; cualquier otra válida se
 * aprueba (`cardInput` ya comprobó el número). Nunca se cobra de verdad.
 */
function resolveCard(card: CardInput | undefined, sub: SubDoc | null): ResolvedCard {
  if (card) {
    const digits = digitsOnly(card.number);
    const saved = { brand: detectCardBrand(digits), last4: digits.slice(-4), testCard: cardBehaviorOf(digits) };
    return { gateway: { brand: saved.brand, last4: saved.last4, behavior: saved.testCard }, saved };
  }
  const pm = sub?.paymentMethod;
  if (!pm?.last4 || !pm.testCard) throw new AppError(422, "card_required", "Agrega una tarjeta para pagar");
  const saved = { brand: pm.brand ?? "visa", last4: pm.last4, testCard: pm.testCard as TestCardBehavior };
  return { gateway: { brand: saved.brand, last4: saved.last4, behavior: saved.testCard }, saved };
}

async function charge(
  tenantId: Types.ObjectId,
  amount: number,
  card: GatewayCard,
  kind: ChargeKind,
  description: string,
  forceFailure = false,
) {
  if (amount <= 0) return { ok: true as const, chargeId: undefined };
  return billingGateway().charge({ tenantId: String(tenantId), amount, currency: "USD", card, kind, description, forceFailure });
}

type NewInvoice = Omit<Partial<InvoiceDoc>, "number" | "lines" | "kind" | "status"> & {
  kind: ChargeKind;
  status: InvoiceDoc["status"];
  lines: InvoiceLine[];
};

async function createInvoice(data: NewInvoice): Promise<InvoiceDoc> {
  const number = await nextNumber("invoice");
  const lines = data.lines ?? [];
  const subtotal = lines.filter((line) => line.amount > 0).reduce((sum, line) => sum + line.amount, 0);
  const created = await Invoice.create({ ...data, number, subtotal });
  return created.toObject() as InvoiceDoc;
}

// ── Renovación: automática, anticipada o manual ──────────────

interface NextPeriod {
  periodStart: Date;
  periodEnd: Date;
  lines: InvoiceLine[];
  amount: number;
  creditApplied: number;
  total: number;
}

/** El período que sigue a `periodStart`, con el saldo a favor descontado. */
function nextPeriodOf(sub: Pick<SubDoc, "interval" | "unitAmount" | "creditCents">, plan: PlanDoc | null, periodStart: Date, timeZone: string): NextPeriod {
  const interval = (sub.interval ?? "month") as BillingInterval;
  const fmt = dayFormat(timeZone);
  const periodEnd = addInterval(periodStart, interval);
  const amount = unitAmountOf(sub, plan);
  const creditApplied = Math.min(sub.creditCents ?? 0, amount);
  const lines: InvoiceLine[] = [
    {
      description: `${plan ? describePlan(plan, interval) : "Suscripción"} · del ${fmt.format(periodStart)} al ${fmt.format(periodEnd)}`,
      amount,
    },
    ...(creditApplied > 0 ? [{ description: "Saldo a favor aplicado", amount: -creditApplied }] : []),
  ];
  return { periodStart, periodEnd, lines, amount, creditApplied, total: amount - creditApplied };
}

const unpaidFilter = { status: { $in: [...UNPAID_INVOICE_STATUSES] } };

/** Desde cuándo se puede renovar a mano: `EARLY_RENEWAL_DAYS` antes del vencimiento. */
const renewalOpensAt = (periodEnd: Date) => new Date(periodEnd.getTime() - EARLY_RENEWAL_DAYS * DAY_MS);

async function renewalView(tenant: TenantDoc, sub: SubDoc | null, hasUnpaid: boolean): Promise<RenewalView | null> {
  if (sub?.status !== "active" || sub.cancelAtPeriodEnd || !sub.currentPeriodEnd) return null;
  const plan = await Plan.findById(sub.planId).lean<PlanDoc>();
  const next = nextPeriodOf(sub, plan, sub.currentPeriodEnd, tenant.timezone);
  const opensAt = renewalOpensAt(sub.currentPeriodEnd);
  return {
    total: next.total,
    lines: next.lines,
    periodStart: next.periodStart.toISOString(),
    periodEnd: next.periodEnd.toISOString(),
    opensAt: opensAt.toISOString(),
    available: !hasUnpaid && billingNow(tenant) >= opensAt,
  };
}

/**
 * Pagar el próximo período antes de que venza (desde 5 días antes). El período
 * nuevo empieza donde termina el actual: no se pierde ningún día. El job ya no
 * cobra en esa fecha, porque el vencimiento se movió.
 */
export async function renewEarly(card: CardInput | undefined): Promise<InvoiceView> {
  const tenant = await loadTenant();
  const sub = await loadSubscription();
  const now = billingNow(tenant);
  if (sub?.status !== "active" || !sub.currentPeriodEnd) {
    throw new AppError(409, "not_active", "Solo se puede renovar una suscripción pagada y al día");
  }
  if (sub.cancelAtPeriodEnd) {
    throw new AppError(409, "cancel_pending", "Tu suscripción termina al final del período: reactívala antes de renovarla");
  }
  if (await Invoice.exists(unpaidFilter)) throw new AppError(409, "invoice_pending", "Primero paga la factura pendiente");
  const opensAt = renewalOpensAt(sub.currentPeriodEnd);
  if (now < opensAt) {
    throw new AppError(409, "renewal_not_open", `Podrás renovar desde el ${dayFormat(tenant.timezone).format(opensAt)}`);
  }

  const plan = await Plan.findById(sub.planId).lean<PlanDoc>();
  const next = nextPeriodOf(sub, plan, sub.currentPeriodEnd, tenant.timezone);
  const resolved = resolveCard(card, sub);
  // Lo paga una persona en la pantalla, no el job: no es un cargo de renovación automática.
  const result = await charge(tenant._id, next.total, resolved.gateway, "initial", "Renovación anticipada");
  if (!result.ok) throw new AppError(402, PAYMENT_DECLINED, result.reason);

  const invoice = await createInvoice({
    status: "paid",
    kind: "renewal",
    lines: next.lines,
    total: next.total,
    creditApplied: next.creditApplied,
    issuedAt: now,
    paidAt: now,
    periodStart: next.periodStart,
    periodEnd: next.periodEnd,
    card: { brand: resolved.saved.brand, last4: resolved.saved.last4 },
    ...(result.chargeId ? { chargeId: result.chargeId } : {}),
  });

  sub.set({
    currentPeriodStart: next.periodStart,
    currentPeriodEnd: next.periodEnd,
    creditCents: (sub.creditCents ?? 0) - next.creditApplied,
    paymentMethod: resolved.saved,
    // Esta era la renovación que iba a fallar: ya está pagada.
    forceRenewalFailure: false,
    notices: (sub.notices ?? []).filter((notice) => !notice.startsWith("renewal_due_")),
  });
  await sub.save();
  const mrr = toMonthly(next.amount, (sub.interval ?? "month") as BillingInterval);
  await SubscriptionEvent.create({
    type: "renewed",
    mrrBefore: mrr,
    mrrAfter: mrr,
    at: now,
    meta: { invoice: formatInvoiceNumber(invoice.number), early: true },
  });
  return toInvoiceView(invoice);
}

/** Encender o apagar el pago automático. Encenderlo pide una tarjeta guardada. */
export async function setAutoRenew(autoRenew: boolean): Promise<void> {
  const sub = await loadSubscription();
  if (sub?.status !== "active") {
    throw new AppError(409, "not_active", "El pago automático se elige con una suscripción pagada y al día");
  }
  if (autoRenew && !sub.paymentMethod?.last4) {
    throw new AppError(422, "card_required", "Agrega una tarjeta para activar el pago automático");
  }
  sub.autoRenew = autoRenew;
  await sub.save();
}

/**
 * Elegir plan y pagar (§7.4, pasos 1 a 4): alta tras la prueba, cambio de plan,
 * de intervalo o de técnicos. Si la pasarela rechaza, no cambia nada.
 */
export async function checkout(input: CheckoutInput): Promise<InvoiceView> {
  const tenant = await loadTenant();
  const sub = await loadSubscription();
  const now = billingNow(tenant);

  if (await Invoice.exists(unpaidFilter)) {
    throw new AppError(409, "invoice_pending", "Primero paga la factura pendiente");
  }
  if (sub?.cancelAtPeriodEnd) {
    throw new AppError(409, "cancel_pending", "Tu suscripción termina al final del período: reactívala antes de cambiarla");
  }

  const computed = await compute(input, tenant, sub, now);
  const card = resolveCard(input.card, sub);
  const kind: ChargeKind = computed.quote.kind === "new" ? "initial" : "change";
  const result = await charge(tenant._id, computed.quote.total, card.gateway, kind, describePlan(computed.plan, input.interval));
  if (!result.ok) throw new AppError(402, PAYMENT_DECLINED, result.reason);

  const invoice = await createInvoice({
    status: "paid",
    kind,
    lines: computed.lines,
    total: computed.quote.total,
    creditApplied: computed.creditApplied,
    issuedAt: now,
    paidAt: now,
    periodStart: computed.periodStart,
    periodEnd: computed.periodEnd,
    card: { brand: card.saved.brand, last4: card.saved.last4 },
    ...(result.chargeId ? { chargeId: result.chargeId } : {}),
  });

  const fromTrial = sub?.status === "trialing" || tenant.status === "trialing";
  await Subscription.updateOne(
    {},
    {
      $set: {
        planId: computed.plan._id,
        interval: input.interval,
        unitAmount: priceFor(computed.plan, input.interval),
        status: "active",
        currentPeriodStart: computed.periodStart,
        currentPeriodEnd: computed.periodEnd,
        cancelAtPeriodEnd: false,
        paymentMethod: card.saved,
        creditCents: computed.quote.creditAfter,
        notices: [],
      },
      $unset: { trialEndsAt: 1, canceledAt: 1, seats: 1 },
    },
    { upsert: true },
  );
  await SubscriptionEvent.create({
    type: computed.eventType,
    mrrBefore: computed.mrrBefore,
    mrrAfter: computed.mrrAfter,
    at: now,
    meta: {
      planCode: computed.plan.code,
      interval: input.interval,
      invoice: formatInvoiceNumber(invoice.number),
      ...(fromTrial ? { fromTrial: true } : {}),
    },
  });
  if (computed.quote.kind === "change") {
    await billingGateway().changePlan({ tenantId: String(tenant._id), planCode: computed.plan.code, interval: input.interval });
  }

  await Tenant.updateOne(
    { _id: tenant._id },
    {
      $set: {
        status: "active",
        planId: computed.plan._id,
        ...(computed.graceLimits
          ? { downgradeGrace: { until: new Date(now.getTime() + DOWNGRADE_GRACE_DAYS * DAY_MS), limits: computed.graceLimits } }
          : {}),
      },
      $unset: { pastDueSince: 1, trialEndsAt: 1, ...(computed.graceLimits ? {} : { downgradeGrace: 1 }) },
    },
  );
  invalidateTenantCache();
  return toInvoiceView(invoice);
}

async function findInvoice(numberText: string) {
  const number = parseInvoiceNumber(numberText);
  const invoice = number === null ? null : await Invoice.findOne({ number });
  if (!invoice) throw new AppError(404, "not_found", "Esa factura no existe");
  return invoice;
}

/** Una factura fallida que se paga: la empresa vuelve a `active` (§7.6). */
async function settleInvoice(
  invoice: Awaited<ReturnType<typeof findInvoice>>,
  paid: { at: Date; card?: ResolvedCard["saved"]; chargeId?: string; manual?: boolean },
): Promise<void> {
  invoice.set({
    status: "paid",
    paidAt: paid.at,
    failureReason: undefined,
    ...(paid.card ? { card: { brand: paid.card.brand, last4: paid.card.last4 } } : {}),
    ...(paid.chargeId ? { chargeId: paid.chargeId } : {}),
    ...(paid.manual ? { markedPaidManually: true } : {}),
  });
  await invoice.save();

  const sub = await loadSubscription();
  if (sub) {
    const plan = await Plan.findById(sub.planId).lean<PlanDoc>();
    sub.set({
      status: "active",
      notices: [],
      creditCents: Math.max(0, (sub.creditCents ?? 0) - (invoice.creditApplied ?? 0)),
      ...(paid.card ? { paymentMethod: paid.card } : {}),
    });
    await sub.save();
    await SubscriptionEvent.create({
      type: "reactivated",
      mrrBefore: 0,
      mrrAfter: toMonthly(unitAmountOf(sub, plan), (sub.interval ?? "month") as BillingInterval),
      at: paid.at,
      meta: { invoice: formatInvoiceNumber(invoice.number), ...(paid.manual ? { manual: true } : {}) },
    });
  }
  await Tenant.updateOne({ _id: requireTenantId() }, { $set: { status: "active" }, $unset: { pastDueSince: 1 } });
  invalidateTenantCache();
  // Si el reloj ya pasó otra renovación mientras estaba impaga, se cobra ahora.
  await runBillingCycle();
}

export async function payInvoice(numberText: string, card: CardInput | undefined): Promise<InvoiceView> {
  const tenant = await loadTenant();
  const invoice = await findInvoice(numberText);
  if (!isUnpaidInvoice(invoice.status)) throw new AppError(409, "invoice_not_due", "Esta factura no tiene un pago pendiente");

  const sub = await loadSubscription();
  const resolved = resolveCard(card, sub);
  // Pagar a mano una factura vencida no es una renovación automática.
  const result = await charge(tenant._id, invoice.total, resolved.gateway, "initial", `Factura ${formatInvoiceNumber(invoice.number)}`);
  if (!result.ok) throw new AppError(402, PAYMENT_DECLINED, result.reason);

  await settleInvoice(invoice, { at: billingNow(tenant), card: resolved.saved, ...(result.chargeId ? { chargeId: result.chargeId } : {}) });
  return toInvoiceView((await Invoice.findById(invoice._id).lean<InvoiceDoc>())!);
}

/** Control de demostración: "como si el cliente pagara por transferencia" (§7.7). */
export async function markInvoicePaid(numberText: string): Promise<InvoiceView> {
  const tenant = await loadTenant();
  const invoice = await findInvoice(numberText);
  if (!isUnpaidInvoice(invoice.status)) throw new AppError(409, "invoice_not_due", "Esta factura no tiene un pago pendiente");
  await settleInvoice(invoice, { at: billingNow(tenant), manual: true });
  return toInvoiceView((await Invoice.findById(invoice._id).lean<InvoiceDoc>())!);
}

/** La suscripción sigue activa hasta el final del período y luego pasa a `canceled` (§7.4, paso 6). */
export async function cancelSubscription(): Promise<void> {
  const sub = await loadSubscription();
  if (sub?.status !== "active") throw new AppError(409, "not_active", "Solo se puede cancelar una suscripción pagada y al día");
  if (sub.cancelAtPeriodEnd) return;
  sub.cancelAtPeriodEnd = true;
  await sub.save();
  await billingGateway().cancel({ tenantId: String(requireTenantId()) });
}

export async function resumeSubscription(): Promise<void> {
  const sub = await loadSubscription();
  if (sub?.status !== "active" || !sub.cancelAtPeriodEnd) {
    throw new AppError(409, "not_canceling", "La suscripción no tiene una cancelación pendiente");
  }
  sub.cancelAtPeriodEnd = false;
  await sub.save();
}

// ── Ciclo diario: renovaciones, impagos y bajas (§7.4 paso 5 y §7.6) ──

/**
 * Lo que `billing.job.ts` hace con la empresa del contexto. Idempotente: con el
 * reloj adelantado varios períodos, renueva cada uno; pasada dos veces, la
 * segunda no hace nada.
 */
export async function runBillingCycle(): Promise<string> {
  const tenant = await loadTenant();
  const sub = await loadSubscription();
  if (!sub) return "sin suscripción";
  const now = billingNow(tenant);
  const done: string[] = [];
  const tenantSet: Record<string, unknown> = {};
  const tenantUnset: Record<string, 1> = {};
  let status = tenant.status ?? "active";
  let pastDueSince = tenant.pastDueSince ?? null;
  const notices = new Set(sub.notices ?? []);
  const fmt = dayFormat(tenant.timezone);
  const plan = await Plan.findById(sub.planId).lean<PlanDoc>();
  const interval = (sub.interval ?? "month") as BillingInterval;
  const mrr = toMonthly(unitAmountOf(sub, plan), interval);

  // Fin de la prueba sin pagar: entra al mismo período de gracia que un impago.
  if (sub.status === "trialing" && sub.trialEndsAt) {
    const left = sub.trialEndsAt.getTime() - now.getTime();
    if (left <= 0) {
      sub.status = "past_due";
      status = "past_due";
      pastDueSince = sub.trialEndsAt;
      tenantSet.status = status;
      tenantSet.pastDueSince = pastDueSince;
      notices.clear();
      await SubscriptionEvent.create({ type: "trial_ended", mrrBefore: 0, mrrAfter: 0, at: sub.trialEndsAt, meta: { planCode: plan?.code } });
      await notifyBillingAdmins(tenant, {
        subject: "Terminó tu prueba de Tekzaya",
        title: "Tu prueba gratis terminó",
        paragraphs: [
          `Los 14 días de prueba de ${tenant.name} terminaron. Elige un plan para seguir usando Tekzaya.`,
          `Hasta el ${fmt.format(new Date(sub.trialEndsAt.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS))} todo sigue igual; después la cuenta queda en solo lectura.`,
        ],
        action: "Elegir un plan",
      });
      done.push("prueba terminada");
    } else if (left <= 3 * DAY_MS && !notices.has("trial_ending")) {
      notices.add("trial_ending");
      await notifyBillingAdmins(tenant, {
        subject: "Tu prueba de Tekzaya termina pronto",
        title: `Tu prueba termina el ${fmt.format(sub.trialEndsAt)}`,
        paragraphs: ["Elige un plan antes de esa fecha para que tu equipo siga trabajando sin interrupciones."],
        action: "Elegir un plan",
      });
      done.push("aviso de fin de prueba");
    }
  }

  // Renovaciones vencidas. Con el reloj adelantado puede haber más de una.
  for (let guard = 0; sub.status === "active" && sub.currentPeriodEnd && sub.currentPeriodEnd <= now && guard < 60; guard++) {
    const periodStart = sub.currentPeriodEnd;
    if (sub.cancelAtPeriodEnd) {
      sub.status = "canceled";
      sub.canceledAt = periodStart;
      status = "canceled";
      tenantSet.status = status;
      tenantSet.canceledAt = periodStart;
      notices.clear();
      await SubscriptionEvent.create({ type: "canceled", mrrBefore: mrr, mrrAfter: 0, at: periodStart, meta: { planCode: plan?.code } });
      await notifyBillingAdmins(tenant, {
        subject: "Tu suscripción a Tekzaya terminó",
        title: "Tu suscripción terminó",
        paragraphs: [
          `La suscripción de ${tenant.name} terminó el ${fmt.format(periodStart)}.`,
          "Guardamos tus datos 90 días. Escríbenos si quieres volver antes de esa fecha.",
        ],
      });
      done.push("cancelada");
      break;
    }

    const { periodEnd, lines, creditApplied, total } = nextPeriodOf(sub, plan, periodStart, tenant.timezone);
    const pm = sub.paymentMethod;
    // Sin pago automático no se intenta cobrar: queda una factura pendiente (salvo que el saldo a favor la cubra).
    const manual = sub.autoRenew === false && total > 0;
    const result = manual
      ? null
      : pm?.last4 || total <= 0
        ? await charge(
            tenant._id,
            total,
            { brand: pm?.brand ?? "visa", last4: pm?.last4 ?? "", behavior: (pm?.testCard ?? "success") as TestCardBehavior },
            "renewal",
            "Renovación",
            sub.forceRenewalFailure ?? false,
          )
        : ({ ok: false, reason: "No hay una tarjeta guardada" } as const);
    if (!manual) sub.forceRenewalFailure = false;
    sub.currentPeriodStart = periodStart;
    sub.currentPeriodEnd = periodEnd;

    const invoice = await createInvoice({
      status: !result ? "open" : result.ok ? "paid" : "failed",
      kind: "renewal",
      lines,
      total,
      creditApplied,
      issuedAt: periodStart,
      periodStart,
      periodEnd,
      ...(result && pm?.last4 ? { card: { brand: pm.brand ?? "visa", last4: pm.last4 } } : {}),
      ...(!result
        ? {}
        : result.ok
          ? { paidAt: periodStart, ...(result.chargeId ? { chargeId: result.chargeId } : {}) }
          : { failureReason: result.reason }),
    });

    if (result?.ok) {
      sub.creditCents = (sub.creditCents ?? 0) - creditApplied;
      await SubscriptionEvent.create({ type: "renewed", mrrBefore: mrr, mrrAfter: mrr, at: periodStart, meta: { invoice: formatInvoiceNumber(invoice.number) } });
      done.push(`renovada (${formatInvoiceNumber(invoice.number)})`);
      continue;
    }

    sub.status = "past_due";
    status = "past_due";
    pastDueSince = periodStart;
    tenantSet.status = status;
    tenantSet.pastDueSince = pastDueSince;
    notices.clear();
    await SubscriptionEvent.create({
      type: "payment_failed",
      mrrBefore: mrr,
      mrrAfter: 0,
      at: periodStart,
      meta: { invoice: formatInvoiceNumber(invoice.number), reason: result ? result.reason : "Pago automático desactivado" },
    });
    const deadlines = `Todo sigue funcionando hasta el ${fmt.format(new Date(periodStart.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS))}. Después la cuenta queda en solo lectura y, el ${fmt.format(new Date(periodStart.getTime() + PAST_DUE_SUSPEND_DAYS * DAY_MS))}, suspendida.`;
    await notifyBillingAdmins(
      tenant,
      result
        ? {
            subject: "No pudimos cobrar tu suscripción a Tekzaya",
            title: "Tu pago no se pudo cobrar",
            paragraphs: [`La renovación de ${tenant.name} por ${formatUsd(total)} fue rechazada: ${result.reason.toLowerCase()}.`, deadlines],
            action: "Pagar ahora",
          }
        : {
            subject: "Tu suscripción a Tekzaya venció",
            title: "Paga para renovar tu suscripción",
            paragraphs: [
              `La suscripción de ${tenant.name} venció el ${fmt.format(periodStart)}. Como el pago automático está desactivado, la factura ${formatInvoiceNumber(invoice.number)} por ${formatUsd(total)} quedó pendiente.`,
              deadlines,
            ],
            action: "Pagar ahora",
          },
    );
    done.push(`${result ? "pago fallido" : "factura pendiente"} (${formatInvoiceNumber(invoice.number)})`);
  }

  // Pago manual: un aviso cuando se abre la renovación, 5 días antes de vencer.
  if (sub.status === "active" && sub.autoRenew === false && !sub.cancelAtPeriodEnd && sub.currentPeriodEnd) {
    const key = `renewal_due_${sub.currentPeriodEnd.toISOString().slice(0, 10)}`;
    if (now >= renewalOpensAt(sub.currentPeriodEnd) && !notices.has(key)) {
      notices.add(key);
      const next = nextPeriodOf(sub, plan, sub.currentPeriodEnd, tenant.timezone);
      await notifyBillingAdmins(tenant, {
        subject: "Tu suscripción a Tekzaya vence pronto",
        title: `Tu suscripción vence el ${fmt.format(sub.currentPeriodEnd)}`,
        paragraphs: [
          `El pago automático está desactivado. Renueva por ${formatUsd(next.total)} antes de esa fecha para que tu equipo siga trabajando sin interrupciones.`,
        ],
        action: "Renovar ahora",
      });
      done.push("aviso de vencimiento");
    }
  }

  // Tramos del impago (§7.6).
  if ((status === "past_due" || status === "suspended") && pastDueSince) {
    const phase = billingPhase(status, pastDueSince, now);
    if (phase === "read_only" && !notices.has("read_only")) {
      notices.add("read_only");
      await notifyBillingAdmins(tenant, {
        subject: "Tu cuenta de Tekzaya está en solo lectura",
        title: "Tu cuenta está en solo lectura",
        paragraphs: [
          "Tu equipo puede ver y exportar, pero no crear ni cambiar nada hasta que se pague.",
          `Si no se paga, el ${fmt.format(new Date(pastDueSince.getTime() + PAST_DUE_SUSPEND_DAYS * DAY_MS))} se suspende el acceso.`,
        ],
        action: "Pagar ahora",
      });
      done.push("solo lectura");
    }
    if (phase === "suspended" && status !== "suspended") {
      status = "suspended";
      tenantSet.status = status;
      notices.add("suspended");
      await SubscriptionEvent.create({ type: "suspended", mrrBefore: 0, mrrAfter: 0, at: now, meta: {} });
      await notifyBillingAdmins(tenant, {
        subject: "Suspendimos el acceso a Tekzaya",
        title: "El acceso de tu empresa está suspendido",
        paragraphs: ["Solo los administradores pueden entrar, a la pantalla de pago. Al pagar, todo vuelve a funcionar al momento."],
        action: "Pagar ahora",
      });
      done.push("suspendida");
    }
  }

  // Empresa cancelada: datos 90 días, avisos a los 60 y a los 85 (§7.6).
  const canceledAt = (tenantSet.canceledAt as Date | undefined) ?? tenant.canceledAt;
  if (status === "canceled" && canceledAt) {
    const days = Math.floor((now.getTime() - canceledAt.getTime()) / DAY_MS);
    const deleteOn = new Date(canceledAt.getTime() + 90 * DAY_MS);
    for (const notice of [60, 85] as const) {
      if (days >= notice && days < 90 && !notices.has(`deletion_${notice}`)) {
        notices.add(`deletion_${notice}`);
        await notifyBillingAdmins(tenant, {
          subject: "Tus datos de Tekzaya se borrarán pronto",
          title: `Tus datos se borrarán el ${fmt.format(deleteOn)}`,
          paragraphs: [`La suscripción de ${tenant.name} está cancelada. Escríbenos antes de esa fecha si quieres volver o exportar tus datos.`],
          inApp: false,
        });
        done.push(`aviso de borrado (${notice} días)`);
      }
    }
    if (days >= 90 && !tenant.deletedAt) {
      // Baja lógica: la empresa deja de existir para la app. El borrado físico de
      // sus documentos y adjuntos es el job de §10, que aún no existe.
      tenantSet.deletedAt = now;
      done.push("datos vencidos: empresa dada de baja");
    }
  }

  // Por encima del plan sin haber bajado desde Facturación (asignado desde la
  // consola, límites recortados, datos de demostración): el mismo plazo.
  if (!tenant.downgradeGrace?.until && !tenant.overLimitSince && status !== "canceled") {
    const exceeded = await exceededLimits();
    if (exceeded.length) {
      const until = new Date(now.getTime() + DOWNGRADE_GRACE_DAYS * DAY_MS);
      tenantSet.downgradeGrace = { until };
      await notifyBillingAdmins(tenant, {
        subject: "Tu empresa usa más de lo que permite su plan",
        title: `Tienes hasta el ${fmt.format(until)} para ajustarte a tu plan`,
        paragraphs: [
          `${tenant.name} usa más de lo que permite su plan en ${describeExceeded(exceeded)}.`,
          "Desactiva lo que sobra o mejora tu plan antes de esa fecha; si no, la cuenta quedará en solo lectura hasta que te ajustes.",
        ],
        action: "Ver mi plan",
      });
      done.push(`por encima del plan: plazo hasta ${until.toISOString().slice(0, 10)} (${exceeded.join(", ")})`);
    }
  }

  // Plazo para ajustarse tras bajar de plan (§4.4). `entitlementsOf` ya aplica
  // los límites nuevos en cuanto vence: aquí se cuenta con ellos.
  const graceUntil = tenant.downgradeGrace?.until;
  if (graceUntil) {
    const reminderKey = `downgrade_ending_${graceUntil.toISOString().slice(0, 10)}`;
    if (graceUntil <= now) {
      tenantUnset.downgradeGrace = 1;
      const exceeded = await exceededLimits();
      if (exceeded.length) {
        tenantSet.overLimitSince = now;
        await notifyBillingAdmins(tenant, {
          subject: "Tu cuenta de Tekzaya está en solo lectura",
          title: "Tu empresa usa más de lo que permite su plan",
          paragraphs: [
            `Terminó el plazo para ajustarte a tu plan y ${tenant.name} sigue por encima en ${describeExceeded(exceeded)}.`,
            "Hasta que te ajustes, nadie puede crear ni cambiar nada. Desactiva lo que sobra o mejora tu plan; el acceso vuelve en cuanto el uso quepa.",
          ],
          action: "Ver mi plan",
        });
        done.push(`fin del plazo tras bajar de plan: solo lectura (${exceeded.join(", ")})`);
      } else {
        await notifyBillingAdmins(tenant, {
          subject: "Terminó el plazo para ajustarte a tu plan",
          title: "Ya rigen los límites de tu plan nuevo",
          paragraphs: ["Tu empresa ya está dentro de su plan. No podrás crear más de lo que permite."],
          action: "Ver mi plan",
        });
        done.push("fin del plazo tras bajar de plan");
      }
    } else if (plan && graceUntil.getTime() - now.getTime() <= 3 * DAY_MS && !notices.has(reminderKey)) {
      // Lo que pasará al vencer: los límites del plan nuevo, sin los del plazo.
      const exceeded = await exceededLimits(
        resolveEntitlements(plan, (tenant.limitsOverride as LimitsOverride | undefined) ?? null),
      );
      if (exceeded.length) {
        notices.add(reminderKey);
        await notifyBillingAdmins(tenant, {
          subject: "Ajústate a tu plan antes de que la cuenta quede en solo lectura",
          title: `El ${fmt.format(graceUntil)} termina el plazo para ajustarte a tu plan`,
          paragraphs: [
            `${tenant.name} todavía usa más de lo que permite su plan en ${describeExceeded(exceeded)}.`,
            "Si sigue así cuando termine el plazo, la cuenta quedará en solo lectura hasta que te ajustes o mejores el plan.",
          ],
          action: "Ver mi plan",
        });
        done.push("aviso: termina el plazo tras bajar de plan");
      }
    }
  }

  sub.notices = [...notices];
  await sub.save();
  if (Object.keys(tenantSet).length || Object.keys(tenantUnset).length) {
    await Tenant.updateOne({ _id: tenant._id }, { ...(Object.keys(tenantSet).length ? { $set: tenantSet } : {}), ...(Object.keys(tenantUnset).length ? { $unset: tenantUnset } : {}) });
    invalidateTenantCache();
  }
  return done.length ? done.join(", ") : "sin cambios";
}

/**
 * Reembolso desde la consola (§8.2, pantalla 6). Devuelve el cobro en la
 * pasarela y deja la factura como reembolsada; no cambia el plan ni el período.
 */
export async function refundInvoice(numberText: string): Promise<InvoiceView> {
  const invoice = await findInvoice(numberText);
  if (invoice.status !== "paid" || invoice.total <= 0) {
    throw new AppError(409, "not_refundable", "Solo se reembolsa una factura pagada con importe");
  }
  if (invoice.chargeId) await billingGateway().refund({ chargeId: invoice.chargeId, amount: invoice.total });
  invoice.set({ status: "refunded" });
  await invoice.save();
  return toInvoiceView(invoice.toObject() as InvoiceDoc);
}
