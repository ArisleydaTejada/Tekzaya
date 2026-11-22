import {
  BILLING_INTERVALS,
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
    minAgents: { type: Number, required: true, default: 0 },
    maxAgents: { type: Number, default: null },
    maxAreas: { type: Number, default: null },
    maxAssets: { type: Number, default: null },
    maxPreventivePlans: { type: Number, default: null },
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
    /** Técnicos contratados. */
    seats: { type: Number, required: true, min: 0 },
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
  "seats_changed",
  "renewed",
  "payment_failed",
  "canceled",
  "reactivated",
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
