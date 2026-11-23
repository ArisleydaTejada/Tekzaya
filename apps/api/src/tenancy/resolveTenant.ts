import { TENANT_OPEN_STATUSES, type TenantStatus } from "@tekzaya/shared";
import type { RequestHandler } from "express";
import type { IncomingHttpHeaders } from "node:http";
import { env, isProduction } from "../config/env";
import { AppError } from "../middleware/errors";
import { Tenant, type TenantDoc } from "../models/tenant.model";
import { runAsTenant } from "./context";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      tenant: TenantDoc;
    }
  }
}

export const TENANT_HEADER = "x-tenant";

/**
 * El subdominio de un host: `acme.tekzaya.com` → `acme`, `acme.localhost` →
 * `acme`. Solo un nivel: `a.b.tekzaya.com` no es una empresa.
 */
export function slugFromHost(host: string | undefined): string | null {
  if (!host) return null;
  const hostname = host.split(":")[0]!.toLowerCase();
  for (const root of [env.ROOT_DOMAIN, isProduction ? null : "localhost"]) {
    if (!root || !hostname.endsWith(`.${root}`)) continue;
    const sub = hostname.slice(0, -root.length - 1);
    return sub && !sub.includes(".") ? sub : null;
  }
  return null;
}

/** Subdominio; fuera de producción, también la cabecera `X-Tenant` y `DEV_TENANT`. */
export function slugFromHeaders(headers: IncomingHttpHeaders): string | null {
  const fromHost = slugFromHost(headers.host);
  if (fromHost) return fromHost;
  if (isProduction) return null;
  const header = headers[TENANT_HEADER];
  const explicit = Array.isArray(header) ? header[0] : header;
  return explicit?.trim().toLowerCase() || env.DEV_TENANT;
}

// Cada petición pregunta por su empresa; una caché corta evita una consulta más
// por petición. Suspender una empresa tarda como mucho esto en notarse.
const CACHE_MS = 60_000;
const cache = new Map<string, { tenant: TenantDoc; at: number }>();

export async function findTenantBySlug(slug: string): Promise<TenantDoc | null> {
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.tenant;
  const tenant = await Tenant.findOne({ slug, deletedAt: null }).lean<TenantDoc>();
  // Lo que no existe no se recuerda: una empresa recién registrada entra al momento.
  if (tenant) cache.set(slug, { tenant, at: Date.now() });
  return tenant;
}

export function invalidateTenantCache(): void {
  cache.clear();
}

export function isTenantOpen(status: TenantStatus | null | undefined): boolean {
  return TENANT_OPEN_STATUSES.includes(status ?? "active");
}

/** La empresa de unas cabeceras, o el error que hay que devolver. */
export async function tenantFromHeaders(headers: IncomingHttpHeaders): Promise<TenantDoc> {
  const slug = slugFromHeaders(headers);
  const tenant = slug ? await findTenantBySlug(slug) : null;
  if (!tenant) throw new AppError(404, "tenant_not_found", "Esta empresa no existe en Tekzaya");
  // Suspendida por impago sí pasa: su administrador entra a pagar y el resto
  // lo frena `billingGate` (plan SaaS §7.6). Cancelada, no.
  if (!isTenantOpen(tenant.status) && tenant.status !== "suspended") {
    throw new AppError(403, "tenant_unavailable", "El acceso de esta empresa no está disponible");
  }
  return tenant;
}

/**
 * Primera pieza de toda ruta de una empresa (plan SaaS §3.2): averigua la
 * empresa y abre su contexto para el resto de la petición. Todo lo que corre
 * después —rutas, servicios, consultas— hereda ese contexto.
 */
export const resolveTenant: RequestHandler = (req, res, next) => {
  tenantFromHeaders(req.headers)
    .then((tenant) => {
      res.locals.tenant = tenant;
      runAsTenant(tenant._id, () => next());
    })
    .catch(next);
};
