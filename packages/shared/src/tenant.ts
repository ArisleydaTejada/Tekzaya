import { z } from "zod";

/** Ciclo de vida de una empresa cliente (plan SaaS §3.1 y §7.6). */
export const TENANT_STATUSES = ["trialing", "active", "past_due", "suspended", "canceled"] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/** Empresas que pueden entrar a la app; las demás quedan fuera hasta pagar o reactivarse. */
export const TENANT_OPEN_STATUSES: readonly TenantStatus[] = ["trialing", "active", "past_due"];

/** Un subdominio: minúsculas, números y guiones, sin guion al principio ni al final. */
export const TENANT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** La empresa en la que está la sesión; la cabecera de la app la muestra. */
export const tenantSummary = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
});
export type TenantSummary = z.infer<typeof tenantSummary>;
