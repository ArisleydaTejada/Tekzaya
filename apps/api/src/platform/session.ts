import { PLATFORM_SESSION_HOURS, platformCan, type PlatformPermission, type PlatformRole } from "@tekzaya/shared";
import type { Request, RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import type { Types } from "mongoose";
import { isProduction, secrets } from "../config/env";
import { AppError } from "../middleware/errors";
import { PlatformAudit, PlatformUser } from "../models/platform.models";
import { runAsPlatform } from "../tenancy/context";

/**
 * Sesión de la consola (plan SaaS §8.1): cookie propia, secreto propio y 8 horas.
 * Un token de una empresa no se puede usar aquí: ni se llama igual ni está
 * firmado con el mismo secreto, y además se exige `aud: "platform"`.
 */

export const PLATFORM_COOKIE = "tkp_session";
const SESSION_SECONDS = PLATFORM_SESSION_HOURS * 3600;
const CHALLENGE_SECONDS = 5 * 60;
const AUDIENCE = "platform";

export interface PlatformActor {
  id: string;
  email: string;
  name: string;
  role: PlatformRole;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      operator: PlatformActor;
    }
  }
}

interface SessionPayload {
  sub: string;
  ver: number;
  /** Solo la sesión completa: el desafío del segundo paso no abre nada. */
  kind: "session" | "mfa";
}

function sign(payload: SessionPayload, seconds: number): string {
  return jwt.sign(payload, secrets.platform, { expiresIn: seconds, audience: AUDIENCE });
}

function verify(token: string, kind: SessionPayload["kind"]): SessionPayload {
  const payload = jwt.verify(token, secrets.platform, { audience: AUDIENCE }) as Partial<SessionPayload>;
  if (!payload.sub || payload.kind !== kind) throw new Error("token de otro tipo");
  return payload as SessionPayload;
}

/** Tras la contraseña: vale 5 minutos y solo para el segundo paso. */
export function issueChallenge(user: { _id: unknown; sessionVersion?: number | null }): string {
  return sign({ sub: String(user._id), ver: user.sessionVersion ?? 0, kind: "mfa" }, CHALLENGE_SECONDS);
}

export function readChallenge(token: string): SessionPayload {
  try {
    return verify(token, "mfa");
  } catch {
    throw new AppError(401, "challenge_expired", "El paso de verificación venció: vuelve a escribir tu contraseña");
  }
}

export function issuePlatformSession(res: Response, user: { _id: unknown; sessionVersion?: number | null }): void {
  res.cookie(PLATFORM_COOKIE, sign({ sub: String(user._id), ver: user.sessionVersion ?? 0, kind: "session" }, SESSION_SECONDS), {
    httpOnly: true,
    sameSite: "strict",
    secure: isProduction,
    path: "/platform",
    maxAge: SESSION_SECONDS * 1000,
  });
}

export function clearPlatformSession(res: Response): void {
  res.clearCookie(PLATFORM_COOKIE, { path: "/platform" });
}

/** Todo `/platform/v1` salvo el inicio de sesión. Corre en `runAsPlatform`: es el único lugar que cruza empresas (§8.3). */
export const requirePlatformAuth: RequestHandler = (req, res, next) => {
  const token = (req.cookies as Record<string, string | undefined>)[PLATFORM_COOKIE];
  let payload: SessionPayload;
  try {
    if (!token) throw new Error("sin cookie");
    payload = verify(token, "session");
  } catch {
    next(new AppError(401, "unauthenticated", "Inicia sesión en la consola"));
    return;
  }
  void runAsPlatform(() => PlatformUser.findById(payload.sub).lean())
    .then((user) => {
      if (!user || user.status !== "active" || (user.sessionVersion ?? 0) !== payload.ver) {
        next(new AppError(401, "unauthenticated", "Tu sesión de la consola se cerró: vuelve a entrar"));
        return;
      }
      res.locals.operator = { id: String(user._id), email: user.email, name: user.name, role: user.role };
      runAsPlatform(() => next());
    })
    .catch(next);
};

export function requirePermission(permission: PlatformPermission): RequestHandler {
  return (_req, res, next) => {
    if (platformCan(res.locals.operator.role, permission)) return next();
    next(new AppError(403, "forbidden", "Tu rol no permite esta acción"));
  };
}

/** Deja constancia de lo que hace un operador (§8.1). Nunca frena la acción. */
export async function audit(
  res: Response,
  action: string,
  detail: string,
  tenant?: { _id: Types.ObjectId; slug: string } | null,
  meta?: Record<string, unknown>,
): Promise<void> {
  const operator = res.locals.operator;
  try {
    await runAsPlatform(() =>
      PlatformAudit.create({
        operatorId: operator.id,
        operatorEmail: operator.email,
        action,
        detail,
        ...(tenant ? { tenantId: tenant._id, tenantSlug: tenant.slug } : {}),
        ...(meta ? { meta } : {}),
      }),
    );
  } catch (error) {
    console.warn("[platform] no se pudo registrar la auditoría:", error);
  }
}

export function routeId(req: Request, name = "id"): string {
  return String(req.params[name] ?? "");
}
