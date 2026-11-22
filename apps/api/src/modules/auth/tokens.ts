import type { Response } from "express";
import jwt from "jsonwebtoken";
import { isProduction, secrets } from "../../config/env";
import { requireTenantId } from "../../tenancy/context";

const ACCESS_COOKIE = "tk_access";
const REFRESH_COOKIE = "tk_refresh";
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface TokenPayload {
  sub: string;
  /** Empresa de la sesión (plan SaaS §3.2): el token de una no sirve en otra. */
  tid: string;
}

function sign(payload: TokenPayload, secret: string, expiresInSeconds: number): string {
  return jwt.sign(payload, secret, { expiresIn: expiresInSeconds });
}

export class WrongTenantError extends Error {}

/**
 * Valida firma y caducidad, y que el token sea de la empresa en curso. Un token
 * sin `tid` (anterior a la multiempresa) tampoco vale: obliga a entrar de nuevo.
 */
function verify(token: string, secret: string): TokenPayload {
  const payload = jwt.verify(token, secret) as Partial<TokenPayload>;
  if (!payload.sub || payload.tid !== String(requireTenantId("Sesión"))) throw new WrongTenantError();
  return payload as TokenPayload;
}

export function verifyAccessToken(token: string): TokenPayload {
  return verify(token, secrets.access);
}

export function verifyRefreshToken(token: string): TokenPayload {
  return verify(token, secrets.refresh);
}

/**
 * Los tokens viajan en cookies httpOnly: el JavaScript de la página no puede
 * leerlos, que es la defensa contra el robo de sesión por XSS (spec §10.4).
 */
export function issueSession(res: Response, userId: string): void {
  const payload = { sub: userId, tid: String(requireTenantId("Sesión")) };
  const common = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction,
    path: "/",
  };
  res.cookie(ACCESS_COOKIE, sign(payload, secrets.access, ACCESS_TTL_SECONDS), {
    ...common,
    maxAge: ACCESS_TTL_SECONDS * 1000,
  });
  res.cookie(REFRESH_COOKIE, sign(payload, secrets.refresh, REFRESH_TTL_SECONDS), {
    ...common,
    maxAge: REFRESH_TTL_SECONDS * 1000,
  });
}

export function clearSession(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { path: "/" });
  res.clearCookie(REFRESH_COOKIE, { path: "/" });
}

export { ACCESS_COOKIE, REFRESH_COOKIE };
