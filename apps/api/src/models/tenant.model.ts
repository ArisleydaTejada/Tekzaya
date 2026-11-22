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
      primaryColor: { type: String },
      loginMessage: { type: String },
    },
    auth: {
      password: { type: Boolean, default: true },
      google: { type: Boolean, default: true },
      allowedDomains: { type: [String], default: [] },
      ssoConfigId: { type: Schema.Types.ObjectId },
    },
    locale: { type: String, default: "es" },
    /** Zona IANA; es el valor inicial de la jornada laboral de la empresa. */
    timezone: {
      type: String,
      required: true,
      validate: { validator: isValidTimeZone, message: "Zona horaria desconocida" },
    },
    trialEndsAt: { type: Date },
    deletedAt: { type: Date },
  },
  { timestamps: true },
);

export const Tenant = model("Tenant", tenantSchema, "tenants");
export type TenantDoc = InferSchemaType<typeof tenantSchema> & { _id: import("mongoose").Types.ObjectId };
