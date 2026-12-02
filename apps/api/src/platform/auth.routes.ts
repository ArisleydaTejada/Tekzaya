import { platformLoginInput, platformTotpInput, type PlatformLoginChallenge, type PlatformOperator } from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { env } from "../config/env";
import { AppError } from "../middleware/errors";
import { validateBody } from "../middleware/validate";
import { PlatformUser, type PlatformUserDoc } from "../models/platform.models";
import { runAsPlatform } from "../tenancy/context";
import {
  audit,
  clearPlatformSession,
  issueChallenge,
  issuePlatformSession,
  readChallenge,
  requirePlatformAuth,
} from "./session";
import { generateTotpSecret, otpauthUri, verifyTotp } from "./totp";

const router = Router();

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

// Más estricto que el login de las empresas: detrás de esta puerta están todas.
const limiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: env.NODE_ENV === "test" ? 1000 : 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "rate_limited", message: "Demasiados intentos. Espera unos minutos." } },
});

export function operatorView(user: Pick<PlatformUserDoc, "email" | "name" | "role" | "status" | "totpEnabled" | "lastLoginAt"> & { _id: unknown }): PlatformOperator {
  return {
    id: String(user._id),
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status ?? "active",
    totpEnabled: user.totpEnabled ?? false,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  };
}

/** Paso 1: la contraseña. Nunca abre sesión: devuelve el desafío del segundo paso. */
router.post("/auth/login", limiter, validateBody(platformLoginInput), async (req, res) => {
  const { email, password } = req.body as { email: string; password: string };
  const invalid = new AppError(401, "invalid_credentials", "Correo o contraseña incorrectos");

  const user = await runAsPlatform(() => PlatformUser.findOne({ email }).select("+passwordHash +totpSecret"));
  if (!user || user.status !== "active") throw invalid;
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw new AppError(423, "account_locked", "Demasiados intentos. Vuelve a intentarlo en unos minutos.");
  }
  if (!(await bcrypt.compare(password, user.passwordHash))) {
    user.failedLoginAttempts = (user.failedLoginAttempts ?? 0) + 1;
    if (user.failedLoginAttempts >= MAX_ATTEMPTS) {
      user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60_000);
      user.failedLoginAttempts = 0;
    }
    await user.save();
    throw invalid;
  }

  // Sin aplicación de códigos todavía: se genera el secreto y se configura ahora.
  let enroll: PlatformLoginChallenge["enroll"] = null;
  if (!user.totpEnabled) {
    user.totpSecret ??= generateTotpSecret();
    enroll = { secret: user.totpSecret, uri: otpauthUri(user.totpSecret, user.email) };
  }
  user.failedLoginAttempts = 0;
  await user.save();

  const body: PlatformLoginChallenge = { challenge: issueChallenge(user), enroll };
  res.json(body);
});

/** Paso 2: el código de la aplicación. Es obligatorio para todos (§8.1). */
router.post("/auth/totp", limiter, validateBody(platformTotpInput), async (req, res) => {
  const { challenge, code } = req.body as { challenge: string; code: string };
  const payload = readChallenge(challenge);
  const user = await runAsPlatform(() => PlatformUser.findById(payload.sub).select("+totpSecret +totpLastStep"));
  if (!user || user.status !== "active" || (user.sessionVersion ?? 0) !== payload.ver || !user.totpSecret) {
    throw new AppError(401, "challenge_expired", "El paso de verificación venció: vuelve a escribir tu contraseña");
  }

  const step = verifyTotp(user.totpSecret, code);
  // Un código ya usado no vale otra vez, aunque siga dentro de su ventana.
  if (step === null || step <= (user.totpLastStep ?? 0)) {
    throw new AppError(401, "invalid_code", "El código no es correcto o ya se usó");
  }
  const enrolled = !user.totpEnabled;
  user.totpEnabled = true;
  user.totpLastStep = step;
  user.lastLoginAt = new Date();
  await user.save();

  issuePlatformSession(res, user);
  res.locals.operator = { id: String(user._id), email: user.email, name: user.name, role: user.role };
  if (enrolled) await audit(res, "operator.totp_enrolled", "Activó la verificación en dos pasos");
  res.json(operatorView(user));
});

router.post("/auth/logout", (_req, res) => {
  clearPlatformSession(res);
  res.status(204).end();
});

router.get("/auth/me", requirePlatformAuth, async (_req, res) => {
  const user = await PlatformUser.findById(res.locals.operator.id).lean();
  if (!user) throw new AppError(401, "unauthenticated", "Inicia sesión en la consola");
  res.json(operatorView(user));
});

export default router;
