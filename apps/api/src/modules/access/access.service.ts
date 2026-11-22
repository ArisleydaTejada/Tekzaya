import {
  DEFAULT_PASSWORD_POLICY,
  passwordFor,
  type AccessSettings,
  type Entitlements,
  type PasswordPolicy,
  type TenantLoginConfig,
} from "@tekzaya/shared";
import path from "node:path";
import type { Types } from "mongoose";
import { uploadDir } from "../../config/env";
import { AppError } from "../../middleware/errors";
import { Tenant, type TenantDoc } from "../../models/tenant.model";
import { requireTenantId } from "../../tenancy/context";

/**
 * Cómo se entra a cada empresa (plan SaaS F3, §5). Lo que el plan no incluye se
 * ignora aunque esté guardado: bajar de plan apaga la marca o los dominios sin
 * borrar lo que la empresa había configurado.
 */

export async function currentTenant(): Promise<TenantDoc> {
  const tenant = await Tenant.findById(requireTenantId("Empresa")).lean<TenantDoc>();
  if (!tenant) throw new AppError(404, "tenant_not_found", "Esta empresa no existe en Tekzaya");
  return tenant;
}

/** Los dominios permitidos, solo si el plan los incluye. */
export function allowedDomainsOf(tenant: TenantDoc, ent: Entitlements): string[] {
  return ent.features.domainRestriction ? (tenant.auth?.allowedDomains ?? []) : [];
}

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

export function emailAllowed(email: string, domains: readonly string[]): boolean {
  return domains.length === 0 || domains.includes(domainOf(email));
}

/**
 * La política propia es del plan Profesional en adelante, igual que los dominios
 * (§5.2): las dos van con la función `domainRestriction` del plan.
 */
export function passwordPolicyOf(tenant: TenantDoc, ent: Entitlements): PasswordPolicy {
  if (!ent.features.domainRestriction) return DEFAULT_PASSWORD_POLICY;
  return {
    minLength: Math.max(DEFAULT_PASSWORD_POLICY.minLength, tenant.auth?.passwordMinLength ?? 10),
    maxAgeDays: tenant.auth?.passwordMaxAgeDays ?? null,
  };
}

/** Rechaza una contraseña nueva que no cumple la política de la empresa. */
export function assertPasswordPolicy(password: string, policy: PasswordPolicy): void {
  const parsed = passwordFor(policy).safeParse(password);
  if (!parsed.success) {
    throw new AppError(422, "validation_error", parsed.error.issues[0]?.message ?? "La contraseña no cumple la política");
  }
}

/**
 * Cuenta desde el último cambio. Quien solo entra con Google no tiene fecha y no
 * caduca; las contraseñas anteriores a F3 empiezan a contar al cambiarse.
 */
export function isPasswordExpired(
  user: { passwordChangedAt?: Date | null },
  policy: PasswordPolicy,
  now = new Date(),
): boolean {
  if (policy.maxAgeDays === null || !user.passwordChangedAt) return false;
  return now.getTime() - user.passwordChangedAt.getTime() > policy.maxAgeDays * 86_400_000;
}

export const LOGO_URL = "/api/v1/branding/logo";

export function logoDir(tenantId: Types.ObjectId | string): string {
  return path.join(uploadDir, String(tenantId), "branding");
}

export function loginConfigOf(tenant: TenantDoc, ent: Entitlements, googleConfigured: boolean): TenantLoginConfig {
  const branding = ent.features.branding
    ? {
        logoUrl: tenant.branding?.logoKey ? `${LOGO_URL}?v=${encodeURIComponent(tenant.branding.logoKey)}` : null,
        primaryColor: tenant.branding?.primaryColor ?? null,
        loginMessage: tenant.branding?.loginMessage ?? null,
      }
    : null;
  return {
    slug: tenant.slug,
    name: tenant.name,
    branding,
    methods: {
      password: tenant.auth?.password !== false,
      google: googleConfigured && tenant.auth?.google !== false,
    },
  };
}

export function accessSettingsOf(tenant: TenantDoc): AccessSettings {
  return {
    password: tenant.auth?.password !== false,
    google: tenant.auth?.google !== false,
    allowedDomains: tenant.auth?.allowedDomains ?? [],
    autoProvision: tenant.auth?.autoProvision ?? false,
    passwordPolicy: {
      minLength: tenant.auth?.passwordMinLength ?? DEFAULT_PASSWORD_POLICY.minLength,
      maxAgeDays: tenant.auth?.passwordMaxAgeDays ?? null,
    },
    branding: {
      logoUrl: tenant.branding?.logoKey ? `${LOGO_URL}?v=${encodeURIComponent(tenant.branding.logoKey)}` : null,
      primaryColor: tenant.branding?.primaryColor ?? null,
      loginMessage: tenant.branding?.loginMessage ?? null,
    },
  };
}
