import {
  PLAN_CODES,
  signupInput,
  type PlanDefinition,
  verifySignupInput,
  workspaceLookupInput,
  type SignupInput,
  type VerifySignupResponse,
} from "@tekzaya/shared";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { env, tenantWebUrl } from "../../config/env";
import { compose, sendMail, sentMail } from "../../mail/mailer";
import { validateBody } from "../../middleware/validate";
import { Plan } from "../../models/billing.models";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { runAsPlatform, runAsTenant } from "../../tenancy/context";
import { isTenantOpen } from "../../tenancy/resolveTenant";
import { issueSession } from "../auth/tokens";
import { checkSlug, startSignup, verifySignup } from "./signup.service";

/**
 * Rutas de la plataforma, sin empresa (plan SaaS §5.1 y §5.4): las usan la
 * landing y `app.tekzaya.com`. Van antes de `resolveTenant`.
 */
const router = Router();

const limiter = (limit: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => env.NODE_ENV === "test",
    handler: (_req, res) => {
      res.status(429).json({ error: { code: "too_many_requests", message: "Demasiados intentos. Espera unos minutos." } });
    },
  });

/**
 * El catálogo público para la tabla de precios de la landing (plan SaaS §9.1):
 * la misma fuente que cobra la API, así nunca hay dos precios distintos. La
 * landing lo lee al compilar.
 */
router.get("/public/plans", limiter(300), async (_req, res) => {
  const plans = await Plan.find({ isPublic: true, isActive: true })
    .select("-_id -__v -createdAt -updatedAt")
    .lean<PlanDefinition[]>();
  plans.sort((a, b) => PLAN_CODES.indexOf(a.code) - PLAN_CODES.indexOf(b.code));
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json(plans);
});

router.get("/public/slug-check", limiter(120), async (req, res) => {
  const slug = String(req.query["slug"] ?? "").trim().toLowerCase();
  res.json(await checkSlug(slug));
});

router.post("/public/signup", limiter(10), validateBody(signupInput), async (req, res) => {
  await startSignup(req.body as SignupInput);
  res.status(202).json({ ok: true });
});

router.post("/public/verify-signup", limiter(30), validateBody(verifySignupInput), async (req, res) => {
  const { tenant, adminId } = await verifySignup((req.body as { token: string }).token);
  // La sesión del administrador nace en el host de su empresa, que es desde
  // donde llega esta petición (el enlace del correo abre ese subdominio).
  await runAsTenant(tenant._id, async () => {
    const admin = await User.findById(adminId).select("sessionVersion").lean();
    issueSession(res, admin!);
  });
  const body: VerifySignupResponse = { slug: tenant.slug, url: tenantWebUrl(tenant.slug) };
  res.json(body);
});

/**
 * Desde `app.` (sin subdominio) se pide el correo y se envían por correo los
 * enlaces a sus empresas. La respuesta es la misma, y llega igual de rápido,
 * exista o no la cuenta: así no se puede averiguar quién está registrado.
 */
router.post("/public/lookup", limiter(10), validateBody(workspaceLookupInput), (req, res) => {
  const { email } = req.body as { email: string };
  void sendWorkspaceLinks(email).catch((error: unknown) => console.warn("[lookup]", error));
  res.status(202).json({ ok: true });
});

async function sendWorkspaceLinks(email: string): Promise<void> {
  const tenants = await runAsPlatform(async () => {
    const users = await User.find({ email, status: { $ne: "disabled" } }).select("tenantId").lean<{ tenantId: unknown }[]>();
    return Tenant.find({ _id: { $in: users.map((user) => user.tenantId) }, deletedAt: null })
      .select("slug name status")
      .lean();
  });
  const open = tenants.filter((tenant) => isTenantOpen(tenant.status));
  if (!open.length) return;

  await sendMail(
    compose(email, "Tus espacios de Tekzaya", {
      title: open.length === 1 ? "Este es tu espacio de Tekzaya" : "Estos son tus espacios de Tekzaya",
      paragraphs: [
        "Alguien, probablemente tú, pidió los enlaces para entrar con este correo.",
        ...open.map((tenant) => `${tenant.name}: ${tenantWebUrl(tenant.slug)}/ingresar`),
      ],
      ...(open.length === 1 ? { action: { label: `Entrar a ${open[0]!.name}`, url: `${tenantWebUrl(open[0]!.slug)}/ingresar` } } : {}),
      footnote: "Si no lo pediste, ignora este mensaje: nadie entra sin tu contraseña.",
    }),
  );
}

/**
 * Solo en las pruebas (E2E): el último correo enviado a una dirección. Fuera de
 * `NODE_ENV=test` la ruta no existe.
 */
if (env.NODE_ENV === "test") {
  router.get("/public/test/last-mail", (req, res) => {
    const to = String(req.query["to"] ?? "").toLowerCase();
    const mail = [...sentMail()].reverse().find((item) => item.to.toLowerCase() === to);
    res.json({ mail: mail ?? null });
  });
}

export default router;
