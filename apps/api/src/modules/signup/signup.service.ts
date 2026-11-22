import { slugProblem, type SignupInput, type SlugCheck } from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { env, tenantWebUrl } from "../../config/env";
import { compose, sendMail } from "../../mail/mailer";
import { Area } from "../../models/area.model";
import { Signup, SIGNUP_TTL_HOURS } from "../../models/signup.model";
import { Tenant, type TenantDoc } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { AppError } from "../../middleware/errors";
import { runAsTenant } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";
import { assignPlan } from "../billing/subscription.service";
import { TRIAL_PLAN_CODE } from "@tekzaya/shared";

/**
 * Registro de una empresa desde la landing (plan SaaS §5.4):
 * formulario → correo de verificación → la empresa nace en prueba de 14 días del
 * plan Profesional, con su administrador ya dentro.
 */

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** ¿Está libre el subdominio? Lo reserva una empresa o un registro sin caducar. */
export async function checkSlug(slug: string): Promise<SlugCheck> {
  const problem = slugProblem(slug);
  if (problem) return { slug, available: false, reason: problem };
  const [tenant, pending] = await Promise.all([
    Tenant.exists({ slug }),
    Signup.exists({ slug, verifiedAt: null, expiresAt: { $gt: new Date() } }),
  ]);
  if (tenant || pending) return { slug, available: false, reason: "Ese subdominio ya está en uso" };
  return { slug, available: true, reason: null };
}

export async function startSignup(input: SignupInput): Promise<void> {
  const check = await checkSlug(input.slug);
  if (!check.available) throw new AppError(409, "slug_taken", check.reason ?? "Ese subdominio no está disponible");

  const token = randomBytes(32).toString("base64url");
  await Signup.create({
    slug: input.slug,
    companyName: input.companyName,
    name: input.name,
    email: input.email,
    passwordHash: await bcrypt.hash(input.password, 10),
    tokenHash: hash(token),
    expiresAt: new Date(Date.now() + SIGNUP_TTL_HOURS * 3_600_000),
  });

  // El enlace abre ya el subdominio de la empresa: la sesión que se emite al
  // verificar queda en ese host y no en el de la landing (§5.3).
  const url = `${tenantWebUrl(input.slug)}/verificar?token=${token}`;
  await sendMail(
    compose(input.email, "Confirma tu correo para crear tu espacio en Tekzaya", {
      title: `Hola, ${input.name}`,
      paragraphs: [
        `Estás creando el espacio de ${input.companyName} en Tekzaya. Confirma tu correo para activarlo.`,
        `Tendrás 14 días de prueba del plan Profesional, sin tarjeta.`,
      ],
      action: { label: "Confirmar mi correo", url },
      footnote: `El enlace vence en ${SIGNUP_TTL_HOURS} horas. Si no fuiste tú, ignora este mensaje.`,
    }),
  );
}

/** Color para el área inicial: el gris acero de la identidad. */
const GENERAL_AREA = { name: "General", color: "#7c8cae", description: "Área inicial: renómbrala o crea las tuyas." };

/**
 * Crea la empresa y su administrador. Lo usa la verificación del registro; las
 * pruebas lo usan para tener una empresa recién nacida.
 */
export async function provisionTenant(data: {
  slug: string;
  companyName: string;
  name: string;
  email: string;
  passwordHash: string;
}): Promise<{ tenant: TenantDoc; adminId: string }> {
  const tenant = await Tenant.create({
    slug: data.slug,
    name: data.companyName,
    status: "trialing",
    timezone: env.COMPANY_TIMEZONE,
    onboarding: { startedAt: new Date() },
  });

  const adminId = await runAsTenant(tenant._id, async () => {
    const area = await Area.create({ ...GENERAL_AREA, isActive: true, receivesTickets: true, categories: [] });
    const admin = await User.create({
      name: data.name,
      email: data.email,
      passwordHash: data.passwordHash,
      passwordChangedAt: new Date(),
      areaId: area._id,
      role: "admin",
      status: "active",
    });
    return String(admin._id);
  });

  await assignPlan(tenant._id, TRIAL_PLAN_CODE, { status: "trialing", seats: 1 });
  invalidateTenantCache();
  const fresh = (await Tenant.findById(tenant._id).lean<TenantDoc>())!;
  return { tenant: fresh, adminId };
}

/** Verifica el enlace: crea la empresa una sola vez y devuelve su administrador. */
export async function verifySignup(token: string): Promise<{ tenant: TenantDoc; adminId: string }> {
  const invalid = new AppError(400, "invalid_token", "Este enlace ya no es válido. Vuelve a registrarte.");
  const signup = await Signup.findOne({ tokenHash: hash(token) });
  if (!signup || signup.verifiedAt || signup.expiresAt < new Date()) throw invalid;

  // Marcar primero: dos clics seguidos en el enlace no crean dos empresas.
  const claimed = await Signup.updateOne({ _id: signup._id, verifiedAt: null }, { $set: { verifiedAt: new Date() } });
  if (!claimed.modifiedCount) throw invalid;

  if (await Tenant.exists({ slug: signup.slug })) {
    throw new AppError(409, "slug_taken", "Ese subdominio ya está en uso: regístrate con otro");
  }
  const result = await provisionTenant(signup.toObject());
  await Signup.updateOne({ _id: signup._id }, { $set: { tenantId: result.tenant._id } });
  return result;
}
