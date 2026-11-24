import { PLATFORM_ROLES } from "@tekzaya/shared";
import { model, Schema, type InferSchemaType, type Types } from "mongoose";
import { tenantPlugin } from "../tenancy/tenantPlugin";

/**
 * Consola de plataforma (plan SaaS F5, §8). Todo esto es de la plataforma y no
 * lleva el plugin de empresa, salvo `AuditEntry`, que es el registro de cada
 * empresa y donde también queda la suplantación (§8.4).
 */

/** Operador de la plataforma. Nunca es un usuario de una empresa (§2.4). */
const platformUserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: PLATFORM_ROLES, required: true },
    status: { type: String, enum: ["active", "disabled"], default: "active" },
    /** Secreto TOTP en base32. Se genera al primer inicio de sesión y se activa al confirmar un código. */
    totpSecret: { type: String, select: false },
    totpEnabled: { type: Boolean, default: false },
    /** El último paso de 30 s usado: un mismo código no sirve dos veces. */
    totpLastStep: { type: Number, default: 0, select: false },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date },
    lastLoginAt: { type: Date },
    sessionVersion: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const PlatformUser = model("PlatformUser", platformUserSchema, "platform_users");
export type PlatformUserDoc = InferSchemaType<typeof platformUserSchema> & { _id: Types.ObjectId };

/** Cada acción de un operador que cambia algo (§8.1). Solo crece. */
const platformAuditSchema = new Schema({
  at: { type: Date, required: true, default: () => new Date() },
  operatorId: { type: Schema.Types.ObjectId, ref: "PlatformUser" },
  operatorEmail: { type: String, required: true },
  action: { type: String, required: true },
  tenantId: { type: Schema.Types.ObjectId, ref: "Tenant" },
  tenantSlug: { type: String },
  detail: { type: String, default: "" },
  meta: { type: Schema.Types.Mixed },
});
platformAuditSchema.index({ at: -1 });
platformAuditSchema.index({ tenantId: 1, at: -1 });

export const PlatformAudit = model("PlatformAudit", platformAuditSchema, "platform_audit_log");

/** Notas internas del equipo sobre un cliente (§8.2, detalle). No las ve la empresa. */
const tenantNoteSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true, index: true },
  authorId: { type: Schema.Types.ObjectId, ref: "PlatformUser" },
  author: { type: String, required: true },
  body: { type: String, required: true },
  at: { type: Date, required: true, default: () => new Date() },
});

export const TenantNote = model("TenantNote", tenantNoteSchema, "tenant_notes");

/**
 * Una fila por empresa y día (§8.3): las gráficas de la consola leen esto y no
 * recorren las colecciones de todas las empresas en cada visita.
 */
const tenantUsageDailySchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
  /** `2026-11-23`, en UTC. */
  day: { type: String, required: true },
  agents: { type: Number, default: 0 },
  requesters: { type: Number, default: 0 },
  /** Personas que entraron en las últimas 24 h y en los últimos 30 días. */
  activeUsers1: { type: Number, default: 0 },
  activeUsers30: { type: Number, default: 0 },
  ticketsCreated: { type: Number, default: 0 },
  workOrdersCreated: { type: Number, default: 0 },
  assets: { type: Number, default: 0 },
  storageBytes: { type: Number, default: 0 },
  aiActions: { type: Number, default: 0 },
});
tenantUsageDailySchema.index({ tenantId: 1, day: 1 }, { unique: true });
tenantUsageDailySchema.index({ day: 1 });

export const TenantUsageDaily = model("TenantUsageDaily", tenantUsageDailySchema, "tenant_usage_daily");

/** Última pasada de cada trabajo programado, para la pantalla Sistema (§8.2, pantalla 8). */
const jobRunSchema = new Schema({
  _id: { type: String, required: true },
  lastRunAt: { type: Date },
  ok: { type: Boolean },
  /** `slug: mensaje` de las empresas que fallaron. */
  errors: { type: [String], default: [] },
});

export const JobRun = model("JobRun", jobRunSchema, "job_runs");

/**
 * Enlace de un solo uso para suplantar (§8.4): la consola lo abre en el
 * subdominio de la empresa y ahí se cambia por una sesión de 30 minutos.
 */
const impersonationTokenSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  operatorId: { type: Schema.Types.ObjectId, ref: "PlatformUser", required: true },
  operatorName: { type: String, required: true },
  tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
  userId: { type: Schema.Types.ObjectId, required: true },
  readOnly: { type: Boolean, default: true },
  reason: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date },
});

export const ImpersonationToken = model("ImpersonationToken", impersonationTokenSchema, "impersonation_tokens");

/**
 * Pase de un solo uso para quien inicia sesión en la dirección de otra empresa:
 * el login comprueba la contraseña allí y la web lo canjea en el subdominio
 * correcto, donde vive la cookie de sesión.
 */
const loginHandoffSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
  userId: { type: Schema.Types.ObjectId, required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date },
});
loginHandoffSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

export const LoginHandoff = model("LoginHandoff", loginHandoffSchema, "login_handoffs");

/** Registro de auditoría de cada empresa: lo que hizo la plataforma dentro de ella. */
const auditEntrySchema = new Schema({
  at: { type: Date, required: true, default: () => new Date() },
  actorType: { type: String, enum: ["platform", "user"], required: true },
  actorName: { type: String, required: true },
  action: { type: String, required: true },
  detail: { type: String, default: "" },
});
auditEntrySchema.plugin(tenantPlugin);
auditEntrySchema.index({ tenantId: 1, at: -1 });

export const AuditEntry = model("AuditEntry", auditEntrySchema, "audit_entries");
