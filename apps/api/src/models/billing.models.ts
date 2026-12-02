import {
  BILLING_INTERVALS,
  INVOICE_STATUSES,
  PLAN_CODES,
  PLAN_FEATURES,
  SUBSCRIPTION_STATUSES,
} from "@tekzaya/shared";
import { model, Schema, type InferSchemaType, type Types } from "mongoose";
import { tenantPlugin } from "../tenancy/tenantPlugin";

/**
 * Suscripciones (plan SaaS F2, §4.3).
 *
 * `Plan` es el catálogo de la plataforma: no lleva el plugin de empresa, igual
 * que `Tenant`. No confundir con `MaintenancePlan` (los preventivos).
 */

const limitsSchema = new Schema(
  {
    maxAgents: { type: Number, default: null },
    maxAreas: { type: Number, default: null },
    maxAssets: { type: Number, default: null },
    maxPreventivePlans: { type: Number, default: null },
    // Sin valor por omisión: un plan guardado antes del campo toma el del catálogo.
    maxSupervisorsPerArea: { type: Number },
    maxAdmins: { type: Number },
    storageGb: { type: Number, default: null },
    storageGbPerAgent: { type: Number, default: 0 },
    aiActionsPerMonth: { type: Number, default: null },
    auditRetentionDays: { type: Number, default: null },
  },
  { _id: false },
);

const featuresSchema = new Schema(
  Object.fromEntries(PLAN_FEATURES.map((feature) => [feature, { type: Boolean, default: false }])),
  { _id: false },
);

const planSchema = new Schema(
  {
    code: { type: String, enum: PLAN_CODES, required: true, unique: true },
    name: { type: String, required: true },
    tagline: { type: String, default: "" },
    isPublic: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    highlighted: { type: Boolean, default: false },
    prices: [
      {
        _id: false,
        interval: { type: String, enum: BILLING_INTERVALS, required: true },
        /** Centavos por técnico y período. */
        amount: { type: Number, required: true },
        currency: { type: String, default: "USD" },
      },
    ],
    limits: { type: limitsSchema, required: true },
    features: { type: featuresSchema, required: true },
  },
  { timestamps: true },
);

export const Plan = model("Plan", planSchema, "plans");
export type PlanDoc = InferSchemaType<typeof planSchema> & { _id: Types.ObjectId };

/** Una activa por empresa. */
const subscriptionSchema = new Schema(
  {
    planId: { type: Schema.Types.ObjectId, ref: "Plan", required: true },
    interval: { type: String, enum: BILLING_INTERVALS, default: "month" },
    status: { type: String, enum: SUBSCRIPTION_STATUSES, required: true },
    currentPeriodStart: { type: Date },
    currentPeriodEnd: { type: Date },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    trialEndsAt: { type: Date },
    /** Tarjeta de prueba (§7): solo marca, últimos 4 y comportamiento. */
    paymentMethod: {
      brand: { type: String },
      last4: { type: String },
      testCard: { type: String },
    },
    /**
     * Precio del período (centavos) al contratar. Las renovaciones cobran esto y no
     * el catálogo: cambiar un precio en la consola no toca a los clientes actuales
     * (§8.2, pantalla 5) salvo que se les aplique a mano.
     */
    unitAmount: { type: Number },
    /** Saldo a favor (centavos) que deja un cambio a menos; se descuenta en la renovación. */
    creditCents: { type: Number, default: 0 },
    /** Control de demostración (§7.7): la próxima renovación falla aunque la tarjeta sea buena. */
    forceRenewalFailure: { type: Boolean, default: false },
    /**
     * Pago automático: al vencer se cobra a la tarjeta guardada. Sin él, el ciclo
     * deja una factura `open` y la empresa entra al mismo período de gracia.
     */
    autoRenew: { type: Boolean, default: true },
    /** Avisos por correo ya enviados en el ciclo actual (`trial_ending`, `read_only`…), para no repetirlos. */
    notices: { type: [String], default: [] },
    canceledAt: { type: Date },
  },
  { timestamps: true },
);
// Una sola por empresa: cambiar de plan modifica esta, no crea otra. Se escribe
// siempre con `upsert` sobre la empresa del contexto (ver `subscription.service`);
// el índice por `tenantId` ya lo crea el plugin.
subscriptionSchema.plugin(tenantPlugin);

export const Subscription = model("Subscription", subscriptionSchema, "subscriptions");

export const SUBSCRIPTION_EVENT_TYPES = [
  "created",
  "trial_started",
  "upgraded",
  "downgraded",
  /** Mismo plan, de mensual a anual o al revés. */
  "interval_changed",
  "renewed",
  "payment_failed",
  "canceled",
  "reactivated",
  // F4: cobro simulado.
  "trial_ended",
  "suspended",
] as const;

/** Historial que solo crece; de él salen el MRR y el abandono de la consola (F5). */
const subscriptionEventSchema = new Schema({
  type: { type: String, enum: SUBSCRIPTION_EVENT_TYPES, required: true },
  /** Centavos al mes. */
  mrrBefore: { type: Number, default: 0 },
  mrrAfter: { type: Number, default: 0 },
  at: { type: Date, required: true, default: () => new Date() },
  meta: { type: Schema.Types.Mixed },
});
subscriptionEventSchema.plugin(tenantPlugin);
subscriptionEventSchema.index({ tenantId: 1, at: -1 });

export const SubscriptionEvent = model("SubscriptionEvent", subscriptionEventSchema, "subscription_events");

/**
 * Consumo del mes: un documento por empresa y período (`2026-11`). Lleva también
 * los avisos de límite ya enviados ese mes, para no repetirlos.
 */
const usageCounterSchema = new Schema({
  period: { type: String, required: true },
  aiActions: { type: Number, default: 0 },
  /** `"agents:80"`, `"storage:100"`… */
  alertsSent: { type: [String], default: [] },
});
usageCounterSchema.plugin(tenantPlugin);
usageCounterSchema.index({ tenantId: 1, period: 1 }, { unique: true });

export const UsageCounter = model("UsageCounter", usageCounterSchema, "usage_counters");

/**
 * Factura de demostración (plan SaaS §7.5): `FAC-0001`, con su propia secuencia
 * por empresa. No tiene validez fiscal y el PDF lo dice.
 */
const invoiceSchema = new Schema({
  number: { type: Number, required: true },
  status: { type: String, enum: INVOICE_STATUSES, required: true },
  /** `initial` (alta o cambio de plan) o `renewal`: la tarjeta 0341 solo falla en las renovaciones. */
  kind: { type: String, enum: ["initial", "renewal", "change"], required: true },
  lines: [{ _id: false, description: { type: String, required: true }, amount: { type: Number, required: true } }],
  subtotal: { type: Number, required: true },
  total: { type: Number, required: true },
  currency: { type: String, default: "USD" },
  /** Fecha del reloj de facturación de la empresa. */
  issuedAt: { type: Date, required: true },
  paidAt: { type: Date },
  periodStart: { type: Date },
  periodEnd: { type: Date },
  card: { brand: { type: String }, last4: { type: String } },
  /** Saldo a favor que descuenta: se gasta cuando la factura se paga, no antes. */
  creditApplied: { type: Number, default: 0 },
  chargeId: { type: String },
  failureReason: { type: String },
  /** Pagada a mano desde los controles de la demostración ("como si pagara por transferencia"). */
  markedPaidManually: { type: Boolean, default: false },
});
invoiceSchema.plugin(tenantPlugin);
invoiceSchema.index({ tenantId: 1, number: 1 }, { unique: true });
invoiceSchema.index({ tenantId: 1, issuedAt: -1 });

export const Invoice = model("Invoice", invoiceSchema, "invoices");
export type InvoiceDoc = InferSchemaType<typeof invoiceSchema> & { _id: Types.ObjectId };
