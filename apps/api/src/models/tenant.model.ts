import { isValidTimeZone, TENANT_STATUSES } from "@tekzaya/shared";
import { model, Schema, type InferSchemaType } from "mongoose";

/**
 * Una empresa cliente (plan SaaS §3.1). No lleva el plugin de empresa: es lo que
 * el plugin usa como filtro. Los campos de planes, marca y acceso se llenan en
 * F2 y F3; aquí quedan con valores que no cambian el comportamiento actual.
 */
const tenantSchema = new Schema(
  {
    /** Subdominio: `acme` → `acme.tekzaya.com`. Único en toda la plataforma. */
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    status: { type: String, enum: TENANT_STATUSES, default: "active" },
    planId: { type: Schema.Types.ObjectId, ref: "Plan" },
    limitsOverride: { type: Schema.Types.Mixed },
    branding: {
      logoUrl: { type: String },
      /** Archivo del logo en `uploads/<tenantId>/branding/`; se sirve sin sesión en el login. */
      logoKey: { type: String },
      primaryColor: { type: String },
      loginMessage: { type: String },
    },
    auth: {
      password: { type: Boolean, default: true },
      google: { type: Boolean, default: true },
      allowedDomains: { type: [String], default: [] },
      /** Quien entra con Google y un dominio permitido se crea como solicitante (F3, §5.2). */
      autoProvision: { type: Boolean, default: false },
      passwordMinLength: { type: Number, default: 10 },
      /** `null` = la contraseña no caduca. */
      passwordMaxAgeDays: { type: Number, default: null },
      ssoConfigId: { type: Schema.Types.ObjectId },
    },
    /** Asistente de bienvenida (F3, §5.4). */
    onboarding: {
      /** Solo las empresas que nacen del registro pasan por el asistente. */
      startedAt: { type: Date },
      completedAt: { type: Date },
      /** Lo que sembró "datos de ejemplo", para poder borrarlo sin tocar nada más. */
      sample: {
        tickets: { type: [Schema.Types.ObjectId], default: undefined },
        assets: { type: [Schema.Types.ObjectId], default: undefined },
        plans: { type: [Schema.Types.ObjectId], default: undefined },
      },
    },
    locale: { type: String, default: "es" },
    /** Zona IANA; es el valor inicial de la jornada laboral de la empresa. */
    timezone: {
      type: String,
      required: true,
      validate: { validator: isValidTimeZone, message: "Zona horaria desconocida" },
    },
    trialEndsAt: { type: Date },
    /**
     * Cobro simulado (F4, §7.6): desde cuándo hay un pago pendiente. Vive aquí y no
     * solo en la suscripción porque cada petición lo mira para cortar las
     * escrituras, y la empresa ya viene en caché.
     */
    pastDueSince: { type: Date },
    canceledAt: { type: Date },
    /** Control de demostración (§7.7): días que se adelanta el reloj de facturación. No toca el SLA. */
    billingClockOffsetDays: { type: Number, default: 0 },
    /** Tras bajar de plan con cosas de sobra: 14 días con los límites anteriores (§4.4). */
    downgradeGrace: {
      until: { type: Date },
      limits: { type: Schema.Types.Mixed },
    },
    /**
     * Venció `downgradeGrace` y la empresa seguía por encima de su plan: queda en
     * solo lectura (salvo lo que reduce el uso) hasta ajustarse o mejorar el plan.
     */
    overLimitSince: { type: Date },
    deletedAt: { type: Date },
  },
  { timestamps: true },
);

export const Tenant = model("Tenant", tenantSchema, "tenants");
export type TenantDoc = InferSchemaType<typeof tenantSchema> & { _id: import("mongoose").Types.ObjectId };
