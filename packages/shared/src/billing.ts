import { z } from "zod";

/**
 * Planes de suscripción (plan SaaS F2, §4). Todos incluyen Tickets y
 * Mantenimiento: lo que cambia entre planes son los límites y las funciones
 * avanzadas. El precio es fijo por plan; los técnicos son solo un límite. Este archivo es la única fuente del catálogo: la API lo siembra, la
 * web lo muestra y la landing lo leerá para la tabla de precios.
 */

export const PLAN_CODES = ["basic", "pro", "enterprise"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export const BILLING_INTERVALS = ["month", "year"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/** `null` = sin límite. */
export const planLimits = z.object({
  maxAgents: z.number().int().min(0).nullable(),
  maxAreas: z.number().int().min(0).nullable(),
  maxAssets: z.number().int().min(0).nullable(),
  maxPreventivePlans: z.number().int().min(0).nullable(),
  /**
   * Supervisores por área. No cuentan como técnicos. Opcional porque los planes
   * guardados antes del campo no lo tienen: `resolveEntitlements` lo completa.
   */
  maxSupervisorsPerArea: z.number().int().min(1).nullable().optional(),
  /**
   * Administradores de la empresa. No cuentan como técnicos. Opcional por los
   * planes guardados antes del campo: `resolveEntitlements` lo completa.
   */
  maxAdmins: z.number().int().min(1).nullable().optional(),
  /** Almacenamiento de adjuntos por empresa, en GB. */
  storageGb: z.number().min(0).nullable(),
  /** GB que suma cada técnico al almacenamiento de la empresa. */
  storageGbPerAgent: z.number().min(0),
  /** 0 = el plan no incluye IA. */
  aiActionsPerMonth: z.number().int().min(0).nullable(),
  auditRetentionDays: z.number().int().min(0).nullable(),
});
export type PlanLimits = z.infer<typeof planLimits>;

export const PLAN_FEATURES = [
  "autoAssign",
  "customSla",
  "customReports",
  "spareParts",
  "branding",
  "domainRestriction",
  "sso",
  "customDomain",
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const planFeatures = z.object(
  Object.fromEntries(PLAN_FEATURES.map((feature) => [feature, z.boolean()])) as Record<
    PlanFeature,
    z.ZodBoolean
  >,
);
export type PlanFeatures = z.infer<typeof planFeatures>;

export const planPrice = z.object({
  interval: z.enum(BILLING_INTERVALS),
  /** Centavos por período, para toda la empresa: no depende de cuántos técnicos tenga. */
  amount: z.number().int().min(0),
  currency: z.literal("USD"),
});
export type PlanPrice = z.infer<typeof planPrice>;

export const planDefinition = z.object({
  code: z.enum(PLAN_CODES),
  name: z.string(),
  tagline: z.string(),
  isPublic: z.boolean(),
  isActive: z.boolean(),
  /** "Más elegido" en la tabla de precios. */
  highlighted: z.boolean().default(false),
  prices: z.array(planPrice),
  limits: planLimits,
  features: planFeatures,
});
export type PlanDefinition = z.infer<typeof planDefinition>;

/** El catálogo inicial (§4.2). La consola de plataforma (F5) lo edita en la base. */
export const PLAN_CATALOG: readonly PlanDefinition[] = [
  {
    code: "basic",
    name: "Básico",
    tagline: "Equipos pequeños que empiezan a ordenar sus solicitudes y equipos",
    isPublic: true,
    isActive: true,
    highlighted: false,
    prices: [
      { interval: "month", amount: 2000, currency: "USD" },
      { interval: "year", amount: 20000, currency: "USD" },
    ],
    limits: {
      maxAgents: 5,
      maxAreas: 2,
      maxAssets: 100,
      maxPreventivePlans: 10,
      maxSupervisorsPerArea: 1,
      maxAdmins: 1,
      storageGb: 5,
      storageGbPerAgent: 0,
      aiActionsPerMonth: 0,
      auditRetentionDays: 30,
    },
    features: {
      autoAssign: false,
      customSla: false,
      customReports: false,
      spareParts: false,
      branding: false,
      domainRestriction: false,
      sso: false,
      customDomain: false,
    },
  },
  {
    code: "pro",
    name: "Profesional",
    tagline: "Empresas medianas con varias áreas",
    isPublic: true,
    isActive: true,
    highlighted: true,
    prices: [
      { interval: "month", amount: 6000, currency: "USD" },
      { interval: "year", amount: 60000, currency: "USD" },
    ],
    limits: {
      maxAgents: 50,
      maxAreas: null,
      maxAssets: 2000,
      maxPreventivePlans: null,
      maxSupervisorsPerArea: 1,
      maxAdmins: 2,
      storageGb: 50,
      storageGbPerAgent: 2,
      aiActionsPerMonth: 500,
      auditRetentionDays: 365,
    },
    features: {
      autoAssign: true,
      customSla: true,
      customReports: true,
      spareParts: true,
      branding: true,
      domainRestriction: true,
      sso: false,
      customDomain: false,
    },
  },
  {
    code: "enterprise",
    name: "Empresa",
    tagline: "Organizaciones grandes o con requisitos de seguridad",
    isPublic: true,
    isActive: true,
    highlighted: false,
    prices: [
      { interval: "month", amount: 12000, currency: "USD" },
      { interval: "year", amount: 120000, currency: "USD" },
    ],
    limits: {
      maxAgents: null,
      maxAreas: null,
      maxAssets: null,
      maxPreventivePlans: null,
      maxSupervisorsPerArea: 3,
      maxAdmins: 4,
      storageGb: 1024,
      storageGbPerAgent: 0,
      aiActionsPerMonth: 5000,
      auditRetentionDays: null,
    },
    features: {
      autoAssign: true,
      customSla: true,
      customReports: true,
      spareParts: true,
      branding: true,
      domainRestriction: true,
      sso: true,
      customDomain: true,
    },
  },
];

/** El plan de la prueba gratis de 14 días (§4.1). */
export const TRIAL_PLAN_CODE: PlanCode = "pro";
export const TRIAL_DAYS = 14;

/** Para mostrar cada función en la web y en la landing. */
export const PLAN_FEATURE_LABELS: Record<PlanFeature, string> = {
  autoAssign: "Asignación automática",
  customSla: "SLA, horario y festivos configurables",
  customReports: "Reportes propios",
  spareParts: "Inventario de repuestos",
  branding: "Marca propia (logo y color)",
  domainRestriction: "Restringir por dominio de correo",
  sso: "SSO (SAML / OIDC)",
  customDomain: "Dominio propio",
};

// ── Lo que puede hacer una empresa ────────────────────────────

/**
 * Plan y excepciones de una empresa, ya unidos. La API decide con esto y la web
 * lo recibe en `GET /me` para pintar candados sin decidir por su cuenta.
 */
export const entitlements = z.object({
  /** `null`: empresa sin plan asignado (interna o anterior a F2): sin límites. */
  planCode: z.enum(PLAN_CODES).nullable(),
  planName: z.string(),
  limits: planLimits,
  features: planFeatures,
});
export type Entitlements = z.infer<typeof entitlements>;

const ALL_FEATURES = Object.fromEntries(PLAN_FEATURES.map((feature) => [feature, true])) as PlanFeatures;

/** Empresa sin plan: todo incluido y nada limitado. */
export const UNLIMITED_ENTITLEMENTS: Entitlements = {
  planCode: null,
  planName: "Sin plan",
  limits: {
    maxAgents: null,
    maxAreas: null,
    maxAssets: null,
    maxPreventivePlans: null,
    maxSupervisorsPerArea: null,
    maxAdmins: null,
    storageGb: null,
    storageGbPerAgent: 0,
    aiActionsPerMonth: null,
    auditRetentionDays: null,
  },
  features: ALL_FEATURES,
};

export const limitsOverride = planLimits.partial().extend({ features: planFeatures.partial().optional() });
export type LimitsOverride = z.infer<typeof limitsOverride>;

/** El del catálogo, para los planes guardados antes de que existiera el límite. */
function defaultSupervisorsPerArea(code: string): number {
  return PLAN_CATALOG.find((plan) => plan.code === code)?.limits.maxSupervisorsPerArea ?? 1;
}

/** El del catálogo, para los planes guardados antes de que existiera el límite. */
export function defaultMaxAdmins(code: string): number {
  return PLAN_CATALOG.find((plan) => plan.code === code)?.limits.maxAdmins ?? 1;
}

/** Cuántos supervisores admite cada área; `null` = sin límite. */
export function supervisorsPerArea(ent: Pick<Entitlements, "limits">): number | null {
  return ent.limits.maxSupervisorsPerArea === undefined ? 1 : ent.limits.maxSupervisorsPerArea;
}

/** Une el plan con las excepciones pactadas a mano (`Tenant.limitsOverride`). */
export function resolveEntitlements(
  plan: Pick<PlanDefinition, "code" | "name" | "limits" | "features"> | null,
  override?: LimitsOverride | null,
): Entitlements {
  if (!plan) return UNLIMITED_ENTITLEMENTS;
  const { features: featureOverride, ...limitOverride } = override ?? {};
  const limits = { ...plan.limits };
  // `null` es «sin límite»: solo se completa lo que falta.
  if (limits.maxSupervisorsPerArea === undefined) limits.maxSupervisorsPerArea = defaultSupervisorsPerArea(plan.code);
  if (limits.maxAdmins === undefined) limits.maxAdmins = defaultMaxAdmins(plan.code);
  for (const [key, value] of Object.entries(limitOverride)) {
    if (value !== undefined) (limits as Record<string, unknown>)[key] = value;
  }
  const features = { ...plan.features };
  for (const [key, value] of Object.entries(featureOverride ?? {})) {
    if (value !== undefined) features[key as PlanFeature] = value;
  }
  return { planCode: plan.code, planName: plan.name, limits, features };
}

// ── Límites y uso ─────────────────────────────────────────────

export const LIMIT_KEYS = ["agents", "admins", "areas", "assets", "preventivePlans", "storage", "aiActions"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

export const LIMIT_LABELS: Record<LimitKey, string> = {
  agents: "Técnicos",
  admins: "Administradores",
  areas: "Áreas",
  assets: "Activos",
  preventivePlans: "Planes preventivos",
  storage: "Almacenamiento",
  aiActions: "Acciones de IA este mes",
};

export const GB = 1024 ** 3;

/**
 * El tope de un límite; `null` = sin límite. El almacenamiento va en bytes y
 * crece con los técnicos en los planes que lo suman por técnico.
 */
export function limitFor(key: LimitKey, ent: Entitlements, agents = 0): number | null {
  const l = ent.limits;
  switch (key) {
    case "agents":
      return l.maxAgents;
    case "admins":
      return l.maxAdmins ?? null;
    case "areas":
      return l.maxAreas;
    case "assets":
      return l.maxAssets;
    case "preventivePlans":
      return l.maxPreventivePlans;
    case "aiActions":
      return l.aiActionsPerMonth;
    case "storage":
      return l.storageGb === null ? null : Math.round((l.storageGb + l.storageGbPerAgent * agents) * GB);
  }
}

export const usageRow = z.object({
  key: z.enum(LIMIT_KEYS),
  label: z.string(),
  used: z.number(),
  limit: z.number().nullable(),
});
export type UsageRow = z.infer<typeof usageRow>;

/** Porcentajes en los que se avisa al administrador (§4.4). */
export const LIMIT_ALERT_THRESHOLDS = [80, 100] as const;

/** El umbral más alto alcanzado, o `null` si no llega a ninguno o no hay límite. */
export function reachedThreshold(used: number, limit: number | null): (typeof LIMIT_ALERT_THRESHOLDS)[number] | null {
  if (limit === null) return null;
  if (limit === 0) return used > 0 ? 100 : null;
  const pct = (used / limit) * 100;
  for (const threshold of [...LIMIT_ALERT_THRESHOLDS].reverse()) if (pct >= threshold) return threshold;
  return null;
}

/**
 * Lo que sobra si la empresa pasa a otro plan: se avisa antes de confirmar y se
 * dan 14 días para ajustarse (§4.4). Las funciones que se pierden van aparte.
 */
export function downgradeConflicts(
  usage: readonly UsageRow[],
  target: Pick<PlanDefinition, "code" | "name" | "limits" | "features">,
  current: Entitlements,
): { overLimits: (UsageRow & { newLimit: number })[]; lostFeatures: PlanFeature[] } {
  const ent = resolveEntitlements(target);
  const agents = usage.find((row) => row.key === "agents")?.used ?? 0;
  const overLimits = usage.flatMap((row) => {
    const newLimit = limitFor(row.key, ent, agents);
    return newLimit !== null && row.used > newLimit ? [{ ...row, newLimit }] : [];
  });
  const lostFeatures = PLAN_FEATURES.filter((f) => current.features[f] && !ent.features[f]);
  return { overLimits, lostFeatures };
}

export const DOWNGRADE_GRACE_DAYS = 14;

// ── Suscripción y pantalla "Plan y facturación" ──────────────

export const SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "canceled", "incomplete"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const subscriptionView = z.object({
  planCode: z.enum(PLAN_CODES),
  interval: z.enum(BILLING_INTERVALS),
  status: z.enum(SUBSCRIPTION_STATUSES),
  currentPeriodEnd: z.string().nullable(),
  trialEndsAt: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
});
export type SubscriptionView = z.infer<typeof subscriptionView>;

export const billingOverview = z.object({
  entitlements,
  subscription: subscriptionView.nullable(),
  usage: z.array(usageRow),
  plans: z.array(planDefinition),
  /** Siempre "simulated": el cobro es de demostración (§7). */
  billingMode: z.literal("simulated"),
});
export type BillingOverview = z.infer<typeof billingOverview>;

/** Precio del período para toda la empresa, en centavos. No depende de los técnicos. */
export function priceFor(plan: Pick<PlanDefinition, "prices">, interval: BillingInterval): number {
  return plan.prices.find((p) => p.interval === interval)?.amount ?? 0;
}

/** En español, 4 cifras no se agrupan por omisión ("2000"); en precios y límites se lee mejor "2.000". */
// Coma para los miles y punto para los decimales ($1,200.50), como los importes de mantenimiento.
const grouped = new Intl.NumberFormat("en-US", { useGrouping: "always", maximumFractionDigits: 2 });

export function formatCount(n: number): string {
  return grouped.format(n);
}

export function formatUsd(cents: number): string {
  return `$${grouped.format(cents / 100)}`;
}

/** Códigos de error de la API cuando el plan no alcanza (§4.5). */
export const LIMIT_REACHED = "limit_reached";
export const FEATURE_NOT_IN_PLAN = "feature_not_in_plan";
