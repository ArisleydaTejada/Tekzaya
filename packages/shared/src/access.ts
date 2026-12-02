import { z } from "zod";
import { TENANT_SLUG_PATTERN } from "./tenant";
import { newPassword, personName } from "./user";

/**
 * Login por empresa y alta de clientes (plan SaaS F3, §5).
 */

// ── Subdominios ───────────────────────────────────────────────

/** Los que usa la plataforma y los que no queremos ver como empresa (§5.4). */
export const RESERVED_SLUGS: readonly string[] = [
  "www", "app", "api", "console", "admin", "status", "docs", "mail", "help",
  "soporte", "support", "billing", "facturacion", "static", "assets", "cdn",
  "login", "signup", "registro", "tekzaya", "localhost",
];

/** Una lista corta y explícita, no un filtro que adivine; basta con que aparezcan dentro. */
const OFFENSIVE_WORDS: readonly string[] = ["puta", "puto", "mierda", "pendejo", "cabron", "verga", "fuck", "shit"];

export function slugProblem(slug: string): string | null {
  if (slug.length < 3) return "Usa al menos 3 caracteres";
  if (slug.length > 40) return "Usa como máximo 40 caracteres";
  if (!TENANT_SLUG_PATTERN.test(slug)) return "Solo minúsculas, números y guiones, sin guion al principio ni al final";
  if (RESERVED_SLUGS.includes(slug) || OFFENSIVE_WORDS.some((word) => slug.includes(word))) {
    return "Ese subdominio no está disponible";
  }
  return null;
}

export const tenantSlug = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((value, ctx) => {
    const problem = slugProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

/** Un subdominio a partir del nombre de la empresa: "Acme S.R.L." → "acme-srl". */
export function suggestSlug(companyName: string): string {
  return companyName
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

export const slugCheck = z.object({
  slug: z.string(),
  available: z.boolean(),
  /** Por qué no, en palabras para la persona. */
  reason: z.string().nullable(),
});
export type SlugCheck = z.infer<typeof slugCheck>;

// ── Lo que ve la pantalla de login de una empresa (§5.1) ──────

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export const tenantLoginConfig = z.object({
  slug: z.string(),
  name: z.string(),
  /** Solo si el plan incluye marca propia. */
  branding: z
    .object({
      logoUrl: z.string().nullable(),
      primaryColor: z.string().nullable(),
      loginMessage: z.string().nullable(),
    })
    .nullable(),
  methods: z.object({ password: z.boolean(), google: z.boolean() }),
});
export type TenantLoginConfig = z.infer<typeof tenantLoginConfig>;

// ── Administración → Acceso (§5.2) ────────────────────────────

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Escribe un dominio como empresa.com");

export const passwordPolicy = z.object({
  /** Nunca menos de lo que exige `newPassword`. */
  minLength: z.number().int().min(10).max(64),
  /** `null` = no caduca. */
  maxAgeDays: z.number().int().min(30).max(730).nullable(),
});
export type PasswordPolicy = z.infer<typeof passwordPolicy>;

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = { minLength: 10, maxAgeDays: null };

export const accessSettings = z.object({
  password: z.boolean(),
  google: z.boolean(),
  allowedDomains: z.array(domain).max(20),
  /** Quien entra con Google y un dominio permitido se crea como solicitante. */
  autoProvision: z.boolean(),
  passwordPolicy,
  branding: z.object({
    logoUrl: z.string().nullable(),
    primaryColor: z.string().regex(HEX_COLOR, "Usa un color como #58479d").nullable(),
    loginMessage: z.string().trim().max(160).nullable(),
  }),
});
export type AccessSettings = z.infer<typeof accessSettings>;

export const updateAccessInput = accessSettings
  .omit({ branding: true })
  .extend({
    branding: accessSettings.shape.branding.omit({ logoUrl: true }),
  })
  .partial()
  .refine((value) => value.password !== false || value.google !== false, {
    message: "Deja al menos un método de acceso activo",
    path: ["password"],
  });
export type UpdateAccessInput = z.infer<typeof updateAccessInput>;

/** La política de contraseña de la empresa, aplicada sobre la regla base. */
export function passwordFor(policy: PasswordPolicy) {
  return newPassword.refine((value) => value.length >= policy.minLength, {
    message: `Al menos ${policy.minLength} caracteres`,
  });
}

// ── Registro de una empresa nueva (§5.4) ──────────────────────

export const signupInput = z.object({
  companyName: z.string().trim().min(2, "Escribe el nombre de la empresa").max(80, "El nombre es muy largo: máximo 80 caracteres"),
  slug: tenantSlug,
  name: personName,
  email: z.email("Escribe un correo válido").transform((value) => value.toLowerCase()),
  password: newPassword,
});
export type SignupInput = z.infer<typeof signupInput>;

export const verifySignupInput = z.object({ token: z.string().min(20) });

export const verifySignupResponse = z.object({ slug: z.string(), url: z.string() });
export type VerifySignupResponse = z.infer<typeof verifySignupResponse>;

/** Buscar las empresas de un correo desde `app.` (§5.1). */
export const workspaceLookupInput = z.object({
  email: z.email("Escribe un correo válido").transform((value) => value.toLowerCase()),
});

export const forgotPasswordInput = z.object({
  email: z.email("Escribe un correo válido").transform((value) => value.toLowerCase()),
});

// ── Asistente de bienvenida (§5.4, paso 3) ────────────────────

export const onboardingState = z.object({
  completed: z.boolean(),
  hasSampleData: z.boolean(),
  areas: z.number(),
  invited: z.number(),
});
export type OnboardingState = z.infer<typeof onboardingState>;

/** Áreas que sugiere el primer paso. */
export const SUGGESTED_AREAS = [
  { name: "IT y Sistemas", color: "#7c8cae" },
  { name: "Mantenimiento", color: "#b08a5b" },
  { name: "Recursos Humanos", color: "#9b6fa8" },
] as const;
