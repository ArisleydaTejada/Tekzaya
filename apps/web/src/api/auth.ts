import {
  meResponse,
  sessionResponse,
  type ChangePasswordInput,
  type LoginInput,
  type MeResponse,
  type UpdateAvailabilityInput,
  type UpdateProfileInput,
} from "@tekzaya/shared";
import { z } from "zod";
import { apiFetch, apiUpload } from "./client";

/** La sesión actual, o `null` si no hay. Renueva la cookie de acceso si caducó. */
export async function getSession(): Promise<MeResponse | null> {
  return (await apiFetch("/auth/session", sessionResponse)).me;
}

export function login(input: LoginInput): Promise<MeResponse> {
  return apiFetch("/auth/login", meResponse, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** `null` cuando el servidor no tiene `GOOGLE_CLIENT_ID`. */
export async function getGoogleClientId(): Promise<string | null> {
  return (await apiFetch("/auth/google/config", z.object({ clientId: z.string().nullable() }))).clientId;
}

/** Canjea el pase con el que el login de otra empresa manda aquí a la persona. */
export function redeemHandoff(token: string): Promise<MeResponse> {
  return apiFetch("/auth/handoff", meResponse, { method: "POST", body: JSON.stringify({ token }) });
}

export function loginWithGoogle(credential: string): Promise<MeResponse> {
  return apiFetch("/auth/google", meResponse, {
    method: "POST",
    body: JSON.stringify({ credential }),
  });
}

/** Canjea el enlace de suplantación de la consola (plan SaaS F5, §8.4). */
export function redeemImpersonation(token: string): Promise<MeResponse> {
  return apiFetch("/auth/impersonate", meResponse, { method: "POST", body: JSON.stringify({ token }) });
}

export async function logout(): Promise<void> {
  await fetch("/api/v1/auth/logout", { method: "POST", credentials: "include" });
}

export function updateMyAvailability(input: UpdateAvailabilityInput): Promise<MeResponse> {
  return apiFetch("/me/availability", meResponse, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

// Mi perfil

export function updateMyProfile(input: UpdateProfileInput): Promise<MeResponse> {
  return apiFetch("/me", meResponse, { method: "PATCH", body: JSON.stringify(input) });
}

export async function changeMyPassword(input: ChangePasswordInput): Promise<void> {
  await apiFetch("/me/password", z.unknown(), {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** La respuesta trae el perfil ya con la foto nueva, para no pedirlo otra vez. */
export function uploadMyAvatar(file: File): Promise<MeResponse> {
  const body = new FormData();
  body.append("file", file);

  return apiUpload("/me/avatar", meResponse, body);
}

export function removeMyAvatar(): Promise<MeResponse> {
  return apiFetch("/me/avatar", meResponse, { method: "DELETE" });
}
