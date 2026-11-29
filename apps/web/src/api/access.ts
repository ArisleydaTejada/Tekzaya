import {
  accessSettings,
  onboardingState,
  slugCheck,
  tenantLoginConfig,
  verifySignupResponse,
  type AccessSettings,
  type OnboardingState,
  type SignupInput,
  type SlugCheck,
  type TenantLoginConfig,
  type UpdateAccessInput,
  type VerifySignupResponse,
} from "@tekzaya/shared";
import { z } from "zod";
import { apiFetch, apiUpload } from "./client";

/**
 * Plan SaaS F3: login por empresa, registro, Administración → Acceso y el
 * asistente de bienvenida.
 */

const ok = z.object({ ok: z.boolean() });

export const accessKeys = {
  loginConfig: ["auth", "tenant"] as const,
  settings: ["admin", "access"] as const,
  onboarding: ["onboarding"] as const,
};

/** Nombre, marca y métodos de la empresa del subdominio. */
export function getLoginConfig(): Promise<TenantLoginConfig> {
  return apiFetch("/auth/tenant", tenantLoginConfig);
}

export async function forgotPassword(email: string): Promise<void> {
  await apiFetch("/auth/forgot-password", ok, { method: "POST", body: JSON.stringify({ email }) });
}

// Registro (de la plataforma, sin empresa)

export function checkSlug(slug: string): Promise<SlugCheck> {
  return apiFetch(`/public/slug-check?slug=${encodeURIComponent(slug)}`, slugCheck);
}

export async function signup(input: SignupInput): Promise<void> {
  await apiFetch("/public/signup", ok, { method: "POST", body: JSON.stringify(input) });
}

export function verifySignup(token: string): Promise<VerifySignupResponse> {
  return apiFetch("/public/verify-signup", verifySignupResponse, { method: "POST", body: JSON.stringify({ token }) });
}

export async function lookupWorkspaces(email: string): Promise<void> {
  await apiFetch("/public/lookup", ok, { method: "POST", body: JSON.stringify({ email }) });
}

// Administración → Acceso

export function getAccessSettings(): Promise<AccessSettings> {
  return apiFetch("/admin/access", accessSettings);
}

export function updateAccessSettings(input: UpdateAccessInput): Promise<AccessSettings> {
  return apiFetch("/admin/access", accessSettings, { method: "PATCH", body: JSON.stringify(input) });
}

export function uploadLogo(file: File): Promise<AccessSettings> {
  const body = new FormData();
  body.append("file", file);

  return apiUpload("/admin/access/logo", accessSettings, body);
}

export function removeLogo(): Promise<AccessSettings> {
  return apiFetch("/admin/access/logo", accessSettings, { method: "DELETE" });
}

// Asistente de bienvenida

export function getOnboarding(): Promise<OnboardingState> {
  return apiFetch("/onboarding", onboardingState);
}

export function loadSampleData(areaId?: string): Promise<OnboardingState> {
  return apiFetch("/onboarding/sample", onboardingState, {
    method: "POST",
    body: JSON.stringify(areaId ? { areaId } : {}),
  });
}

export function clearSampleData(): Promise<OnboardingState> {
  return apiFetch("/onboarding/sample", onboardingState, { method: "DELETE" });
}

export function completeOnboarding(): Promise<OnboardingState> {
  return apiFetch("/onboarding/complete", onboardingState, { method: "POST" });
}
