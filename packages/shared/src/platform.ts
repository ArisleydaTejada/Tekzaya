import { z } from "zod";
import { BILLING_INTERVALS, PLAN_CODES, limitsOverride, planDefinition, SUBSCRIPTION_STATUSES } from "./billing";
import { invoiceView } from "./payments";
import { TENANT_STATUSES } from "./tenant";

/**
 * Consola de plataforma (plan SaaS F5, §8): lo que usa el dueño de Tekzaya para
 * ver a todos sus clientes. Vive aparte de las empresas: otros usuarios
 * (`platform_users`), otra cookie, otro secreto y siempre con dos pasos.
 */

// ── Operadores y permisos (§8.1) ─────────────────────────────

export const PLATFORM_ROLES = ["owner", "support", "finance"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PLATFORM_ROLE_LABELS: Record<PlatformRole, string> = {
  owner: "Dueño",
  support: "Soporte",
  finance: "Finanzas",
};

export const PLATFORM_PERMISSIONS = [
  "view",
  "impersonate",
  "adjust",
  "billing",
  "demo",
  "plans",
  "suspend",
  "operators",
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

/** La tabla de §8.1, tal cual. */
const MATRIX: Record<PlatformPermission, readonly PlatformRole[]> = {
  view: ["owner", "support", "finance"],
  impersonate: ["owner", "support"],
  adjust: ["owner", "support"],
  billing: ["owner", "finance"],
  demo: ["owner", "finance"],
  plans: ["owner"],
  suspend: ["owner"],
  operators: ["owner"],
};

export function platformCan(role: PlatformRole, permission: PlatformPermission): boolean {
  return MATRIX[permission].includes(role);
}

export const PLATFORM_SESSION_HOURS = 8;

export const platformOperator = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.enum(PLATFORM_ROLES),
  status: z.enum(["active", "disabled"]),
  totpEnabled: z.boolean(),
  lastLoginAt: z.string().nullable(),
});
export type PlatformOperator = z.infer<typeof platformOperator>;

export const platformLoginInput = z.object({
  email: z.email("Escribe un correo válido").transform((value) => value.toLowerCase()),
  password: z.string().min(1, "Escribe tu contraseña"),
});

/**
 * Tras la contraseña, siempre un segundo paso. Si el operador aún no activó su
 * aplicación de códigos, viaja el secreto para que la configure ahí mismo.
 */
export const platformLoginChallenge = z.object({
  challenge: z.string(),
  enroll: z.object({ secret: z.string(), uri: z.string() }).nullable(),
});
export type PlatformLoginChallenge = z.infer<typeof platformLoginChallenge>;

export const platformTotpInput = z.object({
  challenge: z.string().min(10),
  code: z.string().trim().regex(/^\d{6}$/, "El código tiene 6 dígitos"),
});

export const createOperatorInput = z.object({
  email: z.email("Escribe un correo válido").transform((value) => value.toLowerCase()),
  name: z.string().trim().min(2).max(80),
  role: z.enum(PLATFORM_ROLES),
  password: z.string().min(12, "Al menos 12 caracteres"),
});
export type CreateOperatorInput = z.infer<typeof createOperatorInput>;

// ── Resumen (§8.2, pantalla 1) ───────────────────────────────

export const platformKpis = z.object({
  /** Centavos. */
  mrr: z.number(),
  mrrPreviousMonth: z.number(),
  arr: z.number(),
  payingCustomers: z.number(),
  trialing: z.number(),
  trialsEndingThisWeek: z.number(),
  /** 0 a 1; `null` si no terminó ninguna prueba en 90 días. */
  trialConversion: z.number().nullable(),
  /** 0 a 1; `null` si no había clientes al empezar el mes. */
  churn: z.number().nullable(),
  arpa: z.number(),
  agents: z.number(),
  requesters: z.number(),
  activeUsers30: z.number(),
});
export type PlatformKpis = z.infer<typeof platformKpis>;

export const mrrMonth = z.object({
  month: z.string(),
  mrr: z.number(),
  new: z.number(),
  expansion: z.number(),
  contraction: z.number(),
  churn: z.number(),
  signups: z.number(),
  cancellations: z.number(),
});
export type MrrMonth = z.infer<typeof mrrMonth>;

export const platformOverview = z.object({
  kpis: platformKpis,
  mrrByMonth: z.array(mrrMonth),
  customersByPlan: z.array(z.object({ plan: z.string(), customers: z.number() })),
  funnel: z.array(z.object({ step: z.string(), tenants: z.number() })),
  activeUsers: z.array(z.object({ day: z.string(), daily: z.number(), monthly: z.number() })),
  volume: z.array(z.object({ week: z.string(), tickets: z.number(), workOrders: z.number() })),
  nearLimit: z.array(
    z.object({ tenantId: z.string(), name: z.string(), slug: z.string(), label: z.string(), used: z.number(), limit: z.number() }),
  ),
  failedPayments: z.array(
    z.object({ tenantId: z.string(), name: z.string(), slug: z.string(), invoice: z.string(), total: z.number(), issuedAt: z.string() }),
  ),
});
export type PlatformOverview = z.infer<typeof platformOverview>;

// ── Clientes (pantallas 2 y 3) ───────────────────────────────

export const HEALTH_LEVELS = ["green", "amber", "red"] as const;
export type HealthLevel = (typeof HEALTH_LEVELS)[number];

export const HEALTH_LABELS: Record<HealthLevel, string> = { green: "Sana", amber: "En riesgo", red: "Crítica" };

export const tenantRow = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  planCode: z.enum(PLAN_CODES).nullable(),
  planName: z.string(),
  status: z.enum(TENANT_STATUSES),
  agents: z.number(),
  agentLimit: z.number().nullable(),
  requesters: z.number(),
  assets: z.number(),
  mrr: z.number(),
  createdAt: z.string(),
  lastActivityAt: z.string().nullable(),
  health: z.enum(HEALTH_LEVELS),
  healthReasons: z.array(z.string()),
});
export type TenantRow = z.infer<typeof tenantRow>;

export const tenantListQuery = z.object({
  q: z.string().trim().max(80).optional(),
  plan: z.enum(PLAN_CODES).optional(),
  status: z.enum(TENANT_STATUSES).optional(),
  since: z.string().optional(),
});
export type TenantListQuery = z.infer<typeof tenantListQuery>;

export const subscriptionEventView = z.object({
  type: z.string(),
  at: z.string(),
  mrrBefore: z.number(),
  mrrAfter: z.number(),
  detail: z.string(),
});
export type SubscriptionEventView = z.infer<typeof subscriptionEventView>;

export const tenantNoteView = z.object({ id: z.string(), author: z.string(), body: z.string(), at: z.string() });
export type TenantNoteView = z.infer<typeof tenantNoteView>;

export const tenantDetail = z.object({
  tenant: tenantRow.extend({
    timezone: z.string(),
    trialEndsAt: z.string().nullable(),
    billingClockOffsetDays: z.number(),
    limitsOverride: limitsOverride.nullable(),
  }),
  admins: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), lastLoginAt: z.string().nullable() })),
  users: z.array(z.object({ id: z.string(), name: z.string(), email: z.string(), role: z.string() })),
  subscription: z
    .object({
      planCode: z.enum(PLAN_CODES),
      interval: z.enum(BILLING_INTERVALS),
      status: z.enum(SUBSCRIPTION_STATUSES),
      currentPeriodEnd: z.string().nullable(),
      cancelAtPeriodEnd: z.boolean(),
      unitAmount: z.number(),
    })
    .nullable(),
  events: z.array(subscriptionEventView),
  usage: z.array(z.object({ key: z.string(), label: z.string(), used: z.number(), limit: z.number().nullable() })),
  /** El tope de supervisores es por área: uno por cada área activa. */
  supervisors: z.object({
    limit: z.number().nullable(),
    areas: z.array(z.object({ name: z.string(), used: z.number() })),
  }),
  activity: z.array(z.object({ week: z.string(), tickets: z.number(), workOrders: z.number(), activeUsers: z.number() })),
  invoices: z.array(invoiceView),
  notes: z.array(tenantNoteView),
});
export type TenantDetail = z.infer<typeof tenantDetail>;

export const changePlanInput = z.object({ planCode: z.enum(PLAN_CODES), interval: z.enum(BILLING_INTERVALS) });
export const extendTrialInput = z.object({ days: z.coerce.number().int().min(1).max(90) });
export const noteInput = z.object({ body: z.string().trim().min(1).max(2000) });
export const impersonateInput = z.object({
  userId: z.string().min(1),
  reason: z.string().trim().min(5, "Escribe el motivo (al menos 5 caracteres)").max(300),
  /** Solo el rol `owner` puede escribir (§8.4). */
  write: z.boolean().default(false),
});
export type ImpersonateInput = z.infer<typeof impersonateInput>;

export const IMPERSONATION_MINUTES = 30;

// ── Suscripciones, planes y facturación (pantallas 4 a 6) ────

export const subscriptionRow = z.object({
  tenantId: z.string(),
  name: z.string(),
  slug: z.string(),
  planCode: z.enum(PLAN_CODES),
  interval: z.enum(BILLING_INTERVALS),
  status: z.enum(SUBSCRIPTION_STATUSES),
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  mrr: z.number(),
});
export type SubscriptionRow = z.infer<typeof subscriptionRow>;

export const platformPlan = planDefinition.extend({ customers: z.number() });
export type PlatformPlan = z.infer<typeof platformPlan>;

export const updateCatalogPlanInput = planDefinition.omit({ code: true });
export type UpdateCatalogPlanInput = z.infer<typeof updateCatalogPlanInput>;

export const platformInvoiceRow = invoiceView.extend({ tenantId: z.string(), tenantName: z.string(), tenantSlug: z.string() });
export type PlatformInvoiceRow = z.infer<typeof platformInvoiceRow>;

// ── Auditoría y sistema (pantallas 7 y 8) ────────────────────

export const auditEntryView = z.object({
  id: z.string(),
  at: z.string(),
  operator: z.string(),
  action: z.string(),
  tenant: z.string().nullable(),
  detail: z.string(),
});
export type AuditEntryView = z.infer<typeof auditEntryView>;

export const jobRunView = z.object({
  name: z.string(),
  lastRunAt: z.string().nullable(),
  ok: z.boolean().nullable(),
  errors: z.array(z.string()),
});

export const systemStatus = z.object({
  jobs: z.array(jobRunView),
  aiActionsThisMonth: z.number(),
  storageBytes: z.number(),
  tenants: z.number(),
  lastSnapshotDay: z.string().nullable(),
});
export type SystemStatus = z.infer<typeof systemStatus>;

/** Cómo se lee cada evento del historial de una suscripción. */
export const SUBSCRIPTION_EVENT_LABELS: Record<string, string> = {
  created: "Alta",
  trial_started: "Inicio de la prueba",
  trial_ended: "Fin de la prueba sin pago",
  upgraded: "Mejora de plan",
  downgraded: "Bajada de plan",
  interval_changed: "Cambio de facturación",
  renewed: "Renovación",
  payment_failed: "Pago fallido",
  reactivated: "Reactivación",
  canceled: "Baja",
  suspended: "Suspensión",
};
