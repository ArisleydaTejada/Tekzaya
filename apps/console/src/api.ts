import {
  apiError,
  auditEntryView,
  platformInvoiceRow,
  platformLoginChallenge,
  platformOperator,
  platformOverview,
  platformPlan,
  subscriptionRow,
  systemStatus,
  tenantDetail,
  tenantNoteView,
  tenantRow,
  type ImpersonateInput,
  type LimitsOverride,
  type PlanCode,
  type BillingInterval,
  type UpdateCatalogPlanInput,
  type CreateOperatorInput,
  type PlatformRole,
} from "@tekzaya/shared";
import { z } from "zod";

/**
 * Todo lo que la consola pide a la API vive bajo `/platform/v1`: otra cookie y
 * otro secreto que la app de las empresas (plan SaaS §8.1).
 */

const BASE = "/platform/v1";

export class ApiError extends Error {
  status: number;
  code: string;
  fields: Record<string, string[]>;

  constructor(status: number, code: string, message: string, fields: Record<string, string[]> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** El primer error por campo que devuelve la API, o el mensaje general. */
export function messageOf(error: Error): string {
  if (error instanceof ApiError) return Object.values(error.fields)[0]?.[0] ?? error.message;

  return error.message;
}

async function call<T extends z.ZodType>(path: string, schema: T, init?: RequestInit): Promise<z.infer<T>> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });

  const payload: unknown = response.status === 204 ? null : await response.json().catch(() => null);

  if (!response.ok) {
    const parsed = apiError.safeParse(payload);

    throw new ApiError(
      response.status,
      parsed.success ? parsed.data.error.code : "unknown_error",
      parsed.success ? parsed.data.error.message : "No se pudo contactar con el servidor",
      parsed.success ? (parsed.data.error.fields ?? {}) : {},
    );
  }

  return schema.parse(payload);
}

/** Lo que se puede mandar como JSON en el cuerpo. */
type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { readonly [key: string]: JsonValue };

const post = (body?: JsonValue): RequestInit => ({ method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** Respuestas sin cuerpo útil (o 204): solo importa que salieran bien. */
const ok = z.unknown().transform(() => true);

const result = z.object({ result: z.unknown() });

// ── Sesión ────────────────────────────────────────────────────

export const operatorKey = ["operator"] as const;

/** El operador con sesión, o `null`. Un 401 aquí no es un error: es que no hay sesión. */
export async function getOperator() {
  try {
    return await call("/auth/me", platformOperator);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;

    throw error;
  }
}

export const login = (email: string, password: string) => call("/auth/login", platformLoginChallenge, post({ email, password }));

export const verifyCode = (challenge: string, code: string) => call("/auth/totp", platformOperator, post({ challenge, code }));

export const logout = () => call("/auth/logout", ok, post());

// ── Pantallas ────────────────────────────────────────────────

export const getOverview = () => call("/overview", platformOverview);

export type TenantFilters = Partial<Record<"q" | "plan" | "status" | "since", string>>;

export function tenantQuery(filters: Readonly<Record<string, string | undefined>>): string {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);

  const text = params.toString();

  return text ? `?${text}` : "";
}

export const getTenants = (filters: TenantFilters) => call(`/tenants${tenantQuery(filters)}`, z.array(tenantRow));

export const tenantsCsvUrl = (filters: TenantFilters) => `${BASE}/tenants.csv${tenantQuery(filters)}`;

export const getTenant = (id: string) => call(`/tenants/${id}`, tenantDetail);

const tenantPath = (id: string, action: string) => `/tenants/${id}/${action}`;

export const tenantActions = {
  changePlan: (id: string, planCode: PlanCode, interval: BillingInterval) => call(tenantPath(id, "plan"), ok, post({ planCode, interval })),
  setLimits: (id: string, limitsOverride: LimitsOverride | null) =>
    call(tenantPath(id, "limits"), ok, { method: "PUT", body: JSON.stringify({ limitsOverride }) }),
  extendTrial: (id: string, days: number) => call(tenantPath(id, "extend-trial"), ok, post({ days })),
  suspend: (id: string) => call(tenantPath(id, "suspend"), ok, post()),
  reactivate: (id: string) => call(tenantPath(id, "reactivate"), ok, post()),
  remove: (id: string) => call(`/tenants/${id}`, ok, { method: "DELETE" }),
  addNote: (id: string, body: string) => call(tenantPath(id, "notes"), tenantNoteView, post({ body })),
  impersonate: (id: string, input: ImpersonateInput) => call(tenantPath(id, "impersonate"), z.object({ url: z.string() }), post(input)),
  markPaid: (id: string, number: string) => call(tenantPath(id, `invoices/${number}/mark-paid`), result, post()),
  refund: (id: string, number: string) => call(tenantPath(id, `invoices/${number}/refund`), result, post()),
  demo: (id: string, action: string, days?: number) =>
    call(tenantPath(id, `demo/${action}`), z.object({ result: z.string() }), post(days === undefined ? {} : { days })),
};

export const getSubscriptions = (status: string, renewingDays: number) =>
  call(`/subscriptions?${new URLSearchParams({ status, renewingDays: String(renewingDays) }).toString()}`, z.array(subscriptionRow));

export const getPlans = () => call("/plans", z.array(platformPlan));

export const updatePlan = (code: PlanCode, input: UpdateCatalogPlanInput) =>
  call(`/plans/${code}`, ok, { method: "PUT", body: JSON.stringify(input) });

export const applyPlanPrice = (code: PlanCode) => call(`/plans/${code}/apply-price`, z.object({ changed: z.number() }), post());

export const getInvoices = (status: string) => call(`/invoices${status ? `?status=${status}` : ""}`, z.array(platformInvoiceRow));

export const getAudit = (filters: { operator?: string; action?: string; tenant?: string }) =>
  call(`/audit${tenantQuery(filters)}`, z.array(auditEntryView));

export const getSystem = () => call("/system", systemStatus);

export const takeSnapshot = () => call("/system/snapshot", ok, post());

export const generateHistory = () => call("/demo/history", z.object({ tenants: z.number(), events: z.number() }), post());

export const clearHistory = () => call("/demo/history", z.object({ removed: z.number() }), { method: "DELETE" });

export const getOperators = () => call("/operators", z.array(platformOperator));

export const createOperator = (input: CreateOperatorInput) => call("/operators", platformOperator, post(input));

export const updateOperator = (id: string, change: { status?: "active" | "disabled"; role?: PlatformRole }) =>
  call(`/operators/${id}`, platformOperator, { method: "PATCH", body: JSON.stringify(change) });

export const resetOperatorTotp = (id: string) => call(`/operators/${id}/reset-2fa`, platformOperator, post());
