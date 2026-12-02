import {
  acceptInviteInput,
  forgotPasswordInput,
  googleLoginInput,
  loginInput,
  resetPasswordInput,
  type AcceptInviteInput,
  type ResetPasswordInput,
} from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import type { Types } from "mongoose";
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { env, tenantWebUrl } from "../../config/env";
import { AppError } from "../../middleware/errors";
import { validateBody } from "../../middleware/validate";
import { Area } from "../../models/area.model";
import { User } from "../../models/user.model";
import { AuditEntry, ImpersonationToken, LoginHandoff } from "../../models/platform.models";
import { Tenant } from "../../models/tenant.model";
import { requireTenantId, runAsPlatform } from "../../tenancy/context";
import { createHash, randomBytes } from "node:crypto";
import { isTenantOpen } from "../../tenancy/resolveTenant";
import {
  allowedDomainsOf,
  assertPasswordPolicy,
  currentTenant,
  domainOf,
  emailAllowed,
  loginConfigOf,
  passwordPolicyOf,
} from "../access/access.service";
import { consumeAccessToken, issueAccessLink, resolveAccessToken, sendAccessLinkMail } from "../admin/accessLinks.service";
import { currentEntitlements } from "../billing/entitlements";
import { assertCanSignIn } from "../billing/gate";
import { buildMeResponse, LOCK_MINUTES, MAX_LOGIN_ATTEMPTS } from "./auth.service";
import { isGoogleAvailable, verifyGoogleCredential } from "./google";
import {
  ACCESS_COOKIE,
  clearSession,
  isCurrentSession,
  IMPERSONATION_TTL_SECONDS,
  impersonationOf,
  issueImpersonationSession,
  issueSession,
  REFRESH_COOKIE,
  verifyAccessToken,
  verifyRefreshToken,
  type TokenPayload,
} from "./tokens";

const router = Router();

const tooMany = (message: string) => (_req: Request, res: import("express").Response) => {
  res.status(429).json({ error: { code: "too_many_requests", message } });
};

// Límite por IP además del bloqueo por cuenta: uno frena la fuerza bruta
// distribuida sobre muchas cuentas, el otro el ataque contra una sola (spec §10.4).
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  // La suite de pruebas inicia decenas de sesiones desde la misma IP; el límite
  // es una defensa contra fuerza bruta, no parte del contrato de los endpoints.
  skip: () => env.NODE_ENV === "test",
  handler: tooMany("Demasiados intentos desde este equipo. Espera unos minutos."),
});

/**
 * Y por empresa y correo (plan SaaS §5.3): la misma dirección en dos empresas son
 * dos cuentas distintas, y una no debe agotar los intentos de la otra.
 */
const accountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test",
  keyGenerator: (req) => {
    const email = String((req.body as { email?: unknown } | undefined)?.email ?? "").toLowerCase();
    return `${String(requireTenantId("Límite de intentos"))}:${email}`;
  },
  handler: tooMany("Demasiados intentos con esta cuenta. Espera unos minutos."),
});

const methodDisabled = (method: string) =>
  new AppError(403, "method_disabled", `Esta empresa no permite entrar con ${method}`);

/** Lo que pinta la pantalla de login de la empresa: nombre, marca y métodos (§5.1). */
router.get("/auth/tenant", async (_req, res) => {
  const [tenant, ent] = await Promise.all([currentTenant(), currentEntitlements()]);
  res.json(loginConfigOf(tenant, ent, isGoogleAvailable()));
});

router.post("/auth/login", loginLimiter, validateBody(loginInput), accountLimiter, async (req, res) => {
  const { email, password } = req.body as { email: string; password: string };

  const tenant = await currentTenant();
  if (tenant.auth?.password === false) throw methodDisabled("contraseña");

  const user = await User.findOne({ email: email.toLowerCase() }).select("+passwordHash");

  // Mismo mensaje exista o no la cuenta: no se confirma qué correos están registrados.
  const invalid = new AppError(401, "invalid_credentials", "Correo o contraseña incorrectos");

  if (!user) await redirectToOwnWorkspace(email, password);
  if (!user?.passwordHash) throw invalid;

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
    throw new AppError(
      423,
      "account_locked",
      `Demasiados intentos. Inténtalo de nuevo en ${minutes} minutos.`,
    );
  }

  if (!(await bcrypt.compare(password, user.passwordHash))) {
    user.failedLoginAttempts = (user.failedLoginAttempts ?? 0) + 1;
    if (user.failedLoginAttempts >= MAX_LOGIN_ATTEMPTS) {
      user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60_000);
      user.failedLoginAttempts = 0;
    }
    await user.save();
    throw invalid;
  }

  if (user.status !== "active") {
    throw new AppError(403, "account_disabled", "Tu cuenta no está habilitada");
  }
  assertCanSignIn(tenant, user.role);

  user.failedLoginAttempts = 0;
  user.lockedUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();

  issueSession(res, user);
  res.json(await buildMeResponse(String(user._id)));
});

const HANDOFF_TTL_MS = 2 * 60_000;
/** Cuántas cuentas de otras empresas se prueban como mucho: cada una es un bcrypt. */
const MAX_HANDOFF_CANDIDATES = 5;

/**
 * Quien escribe su correo en la dirección de otra empresa (`beta.com` en la de
 * demo) no tiene cuenta aquí. Si el correo y la contraseña coinciden con una
 * cuenta de otra empresa, no se le deja en «correo o contraseña incorrectos»: se
 * le manda a su subdominio con un pase de un solo uso. Solo se revela la empresa
 * a quien ya sabe la contraseña, así que no sirve para averiguar quién está dónde.
 */
async function redirectToOwnWorkspace(email: string, password: string): Promise<void> {
  const here = String(requireTenantId("Inicio de sesión"));
  const match = await runAsPlatform(async () => {
    const candidates = await User.find({ email: email.toLowerCase(), status: "active", tenantId: { $ne: here } })
      .select("+passwordHash tenantId lockedUntil")
      .limit(MAX_HANDOFF_CANDIDATES)
      .lean<{ _id: Types.ObjectId; tenantId: Types.ObjectId; passwordHash?: string; lockedUntil?: Date }[]>();
    for (const candidate of candidates) {
      if (!candidate.passwordHash || (candidate.lockedUntil && candidate.lockedUntil > new Date())) continue;
      if (!(await bcrypt.compare(password, candidate.passwordHash))) continue;
      const tenant = await Tenant.findOne({ _id: candidate.tenantId, deletedAt: null })
        .select("slug name status auth")
        .lean();
      if (!tenant || tenant.auth?.password === false) continue;
      if (!isTenantOpen(tenant.status) && tenant.status !== "suspended") continue;
      return { user: candidate, tenant };
    }
    return null;
  });
  if (!match) return;

  const token = randomBytes(32).toString("base64url");
  await runAsPlatform(() =>
    LoginHandoff.create({
      tokenHash: createHash("sha256").update(token).digest("hex"),
      tenantId: match.tenant._id,
      userId: match.user._id,
      expiresAt: new Date(Date.now() + HANDOFF_TTL_MS),
    }),
  );
  throw new AppError(409, "other_workspace", `Tu cuenta es de ${match.tenant.name}. Te llevamos allí…`, {
    url: `${tenantWebUrl(match.tenant.slug)}/continuar?token=${token}`,
    tenantName: match.tenant.name,
  });
}

/** Canje del pase de `redirectToOwnWorkspace`, ya en el subdominio de la empresa. */
router.post("/auth/handoff", async (req, res) => {
  const token = String((req.body as { token?: unknown }).token ?? "");
  const invalid = new AppError(400, "invalid_token", "Este enlace ya no es válido. Inicia sesión de nuevo.");
  if (token.length < 20) throw invalid;
  const tenantId = requireTenantId("Inicio de sesión");
  const tokenHash = createHash("sha256").update(token).digest("hex");

  const grant = await runAsPlatform(() =>
    LoginHandoff.findOneAndUpdate(
      { tokenHash, tenantId, usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { returnDocument: "after" },
    ).lean(),
  );
  if (!grant) throw invalid;
  const user = await User.findById(grant.userId);
  if (!user || user.status !== "active") throw invalid;
  assertCanSignIn(await currentTenant(), user.role);

  user.failedLoginAttempts = 0;
  user.lockedUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();

  issueSession(res, user);
  res.json(await buildMeResponse(String(user._id)));
});

/** El ID de cliente es público por diseño; la interfaz lo necesita para abrir el botón de Google. */
router.get("/auth/google/config", (_req, res) => {
  res.json({ clientId: env.GOOGLE_CLIENT_ID ?? null });
});

router.post("/auth/google", validateBody(googleLoginInput), async (req, res) => {
  if (!isGoogleAvailable()) {
    throw new AppError(
      503,
      "google_not_configured",
      "El acceso con Google no está configurado en este servidor",
    );
  }
  const [tenant, ent] = await Promise.all([currentTenant(), currentEntitlements()]);
  if (tenant.auth?.google === false) throw methodDisabled("Google");

  const { credential } = req.body as { credential: string };
  const identity = await verifyGoogleCredential(credential);
  const email = identity?.email?.toLowerCase();
  if (!email) throw new AppError(401, "invalid_credentials", "Google no devolvió un correo");

  // Los dominios de la empresa (plan Profesional+); si no tiene, el del servidor.
  const domains = allowedDomainsOf(tenant, ent);
  const effective = domains.length ? domains : env.ALLOWED_GOOGLE_DOMAIN ? [env.ALLOWED_GOOGLE_DOMAIN] : [];
  if (!emailAllowed(email, effective)) {
    throw new AppError(
      403,
      "google_domain_not_allowed",
      `Solo se permite el acceso con cuentas ${effective.map((d) => `@${d}`).join(", ")}`,
    );
  }

  let user = await User.findOne({ email });

  // Alta automática (§5.2): quien entra con un dominio permitido y no tiene
  // cuenta se crea como solicitante. Exige dominios: sin ellos, cualquiera con
  // una cuenta de Google entraría a la empresa.
  if (!user && tenant.auth?.autoProvision && domains.includes(domainOf(email))) {
    const area = await Area.findOne({ isActive: { $ne: false } }).sort({ createdAt: 1 }).select("_id").lean();
    if (area) {
      user = await User.create({
        name: identity?.name?.trim() || email.split("@")[0]!,
        email,
        areaId: area._id,
        role: "requester",
        status: "active",
        ...(identity?.sub ? { googleId: identity.sub } : {}),
      });
    }
  }

  // Sin alta automática no hay registro público: si la persona no fue invitada, no entra (spec §3.2).
  if (!user || user.status !== "active") {
    throw new AppError(
      403,
      "unknown_google_account",
      "Tu cuenta no está habilitada. Contacta al administrador.",
    );
  }

  assertCanSignIn(tenant, user.role);

  if (!user.googleId && identity?.sub) {
    user.googleId = identity.sub;
  }
  user.lastLoginAt = new Date();
  await user.save();

  issueSession(res, user);
  res.json(await buildMeResponse(String(user._id)));
});

/** El usuario del token si sigue activo y su sesión es la vigente; si no, `null`. */
async function activeUserOf(token: string | undefined, verify: (token: string) => TokenPayload) {
  if (!token) return null;
  let payload: TokenPayload;
  try {
    payload = verify(token);
  } catch {
    return null;
  }
  const user = await User.findById(payload.sub).select("status sessionVersion").lean();
  return user?.status === "active" && isCurrentSession(payload, user) ? user : null;
}

/**
 * ¿Hay sesión? Es lo primero que pregunta la web al abrirse, también en la
 * pantalla de inicio, donde lo normal es que no la haya. Por eso contesta siempre
 * 200: con la persona, renovando la cookie de acceso si ya caducó, o con `null`.
 */
router.get("/auth/session", async (req, res) => {
  const cookies = req.cookies as Record<string, string | undefined>;

  const current = await activeUserOf(cookies[ACCESS_COOKIE], verifyAccessToken);
  if (current) {
    const me = await buildMeResponse(String(current._id));
    const impersonation = impersonationOf(cookies[ACCESS_COOKIE]);
    res.json({ me: impersonation ? { ...me, impersonation } : me });
    return;
  }

  const renewed = await activeUserOf(cookies[REFRESH_COOKIE], verifyRefreshToken);
  if (renewed) {
    issueSession(res, renewed);
    res.json({ me: await buildMeResponse(String(renewed._id)) });
    return;
  }

  // Cookies caducadas o de una cuenta desactivada: se borran para no volver a enviarlas.
  if (cookies[ACCESS_COOKIE] || cookies[REFRESH_COOKIE]) clearSession(res);
  res.json({ me: null });
});

router.post("/auth/refresh", async (req, res) => {
  const token = (req.cookies as Record<string, string | undefined>)[REFRESH_COOKIE];
  if (!token) throw new AppError(401, "unauthenticated", "No hay sesión que renovar");

  const user = await activeUserOf(token, verifyRefreshToken);
  if (!user) {
    clearSession(res);
    throw new AppError(401, "session_expired", "Tu sesión expiró, vuelve a entrar");
  }

  issueSession(res, user);
  res.json(await buildMeResponse(String(user._id)));
});

// ── Invitaciones y restablecimiento (spec §7.7) ───────────────
// Estas rutas son públicas por necesidad —quien las usa todavía no tiene
// sesión—, así que el límite por IP es lo que frena probar enlaces.

const tokenLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.NODE_ENV === "test",
  handler: tooMany("Demasiados intentos. Espera unos minutos."),
});

/** Lo que la pantalla muestra antes de pedir la contraseña, para dar confianza. */
router.get("/auth/access", tokenLimiter, async (req, res) => {
  const token = String(req.query["token"] ?? "");
  const purpose = req.query["purpose"] === "reset" ? "reset" : "invite";

  const resolved = await resolveAccessToken(token, purpose);
  const user = await User.findById(resolved.userId).select("name email areaId").lean();
  if (!user) throw new AppError(400, "invalid_token", "Este enlace ya no es válido");

  const area = await Area.findById(user.areaId).select("name").lean();
  res.json({
    name: user.name,
    email: user.email,
    areaName: area?.name ?? "Sin área",
    purpose: resolved.purpose,
  });
});

/**
 * Contraseña nueva por enlace: cumple la política de la empresa, sube la versión
 * de sesión (las sesiones abiertas en otros equipos se cierran) y devuelve el
 * usuario para emitirle la sesión nueva.
 */
async function applyNewPassword(userId: string, password: string) {
  const [tenant, ent] = await Promise.all([currentTenant(), currentEntitlements()]);
  assertPasswordPolicy(password, passwordPolicyOf(tenant, ent));

  const user = await User.findById(userId);
  if (!user) throw new AppError(400, "invalid_token", "Este enlace ya no es válido");

  user.set("passwordHash", await bcrypt.hash(password, 10));
  user.set("passwordChangedAt", new Date());
  user.set("sessionVersion", (user.get("sessionVersion") ?? 0) + 1);
  user.set("status", "active");
  user.set("failedLoginAttempts", 0);
  user.set("lockedUntil", undefined);
  user.set("lastLoginAt", new Date());
  await user.save();

  await consumeAccessToken(userId);
  return user;
}

router.post(
  "/auth/accept-invite",
  tokenLimiter,
  validateBody(acceptInviteInput),
  async (req, res) => {
    const input = req.body as AcceptInviteInput;
    const resolved = await resolveAccessToken(input.token, "invite");

    if (input.name) {
      await User.updateOne({ _id: resolved.userId }, { $set: { name: input.name } });
    }
    const user = await applyNewPassword(resolved.userId, input.password);

    // Entra directamente: pedirle que inicie sesión justo después de elegir la
    // contraseña solo añade un paso donde puede equivocarse.
    issueSession(res, user);
    res.json(await buildMeResponse(resolved.userId));
  },
);

router.post(
  "/auth/reset-password",
  tokenLimiter,
  validateBody(resetPasswordInput),
  async (req, res) => {
    const input = req.body as ResetPasswordInput;
    const resolved = await resolveAccessToken(input.token, "reset");

    const user = await applyNewPassword(resolved.userId, input.password);

    issueSession(res, user);
    res.json(await buildMeResponse(resolved.userId));
  },
);

/**
 * "¿Olvidaste tu contraseña?" (§6): manda el enlace de restablecimiento al correo.
 * La respuesta es siempre la misma, exista o no la cuenta.
 */
router.post("/auth/forgot-password", tokenLimiter, validateBody(forgotPasswordInput), accountLimiter, async (req, res) => {
  const { email } = req.body as { email: string };
  const tenant = await currentTenant();
  if (tenant.auth?.password !== false) {
    const user = await User.findOne({ email, status: "active" }).select("_id name email").lean();
    if (user) {
      const link = await issueAccessLink(String(user._id), "reset");
      await sendAccessLinkMail({ name: user.name, email: user.email }, link, "reset");
    }
  }
  res.status(202).json({ ok: true });
});

router.post("/auth/logout", (_req, res) => {
  clearSession(res);
  res.status(204).end();
});

/**
 * Suplantación (plan SaaS §8.4): la consola abre aquí un enlace de un solo uso y
 * se cambia por una sesión de 30 minutos como esa persona. El enlace es de esta
 * empresa y de nadie más, y queda en la auditoría de la empresa.
 */
router.post("/auth/impersonate", async (req, res) => {
  const token = String((req.body as { token?: unknown }).token ?? "");
  const invalid = new AppError(400, "invalid_token", "Este enlace de acceso ya no es válido. Pide otro desde la consola.");
  if (token.length < 20) throw invalid;
  const tenantId = requireTenantId("Suplantación");
  const tokenHash = createHash("sha256").update(token).digest("hex");

  const grant = await runAsPlatform(() =>
    ImpersonationToken.findOneAndUpdate(
      { tokenHash, tenantId, usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { returnDocument: "after" },
    ).lean(),
  );
  if (!grant) throw invalid;
  const user = await User.findById(grant.userId).lean();
  if (!user || user.status !== "active") throw invalid;

  issueImpersonationSession(res, user, { op: String(grant.operatorId), name: grant.operatorName, ro: grant.readOnly });
  await AuditEntry.create({
    actorType: "platform",
    actorName: grant.operatorName,
    action: "impersonation.started",
    detail: `Entró como ${user.name} (${grant.readOnly ? "solo lectura" : "con escritura"}). Motivo: ${grant.reason}`,
  });
  const me = await buildMeResponse(String(user._id));
  res.json({
    ...me,
    impersonation: {
      operatorName: grant.operatorName,
      readOnly: grant.readOnly,
      expiresAt: new Date(Date.now() + IMPERSONATION_TTL_SECONDS * 1000).toISOString(),
    },
  });
});

export default router;
