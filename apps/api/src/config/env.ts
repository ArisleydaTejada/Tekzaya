import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { z } from "zod";
import { DEFAULT_GEMINI_MODEL, isValidTimeZone } from "@tekzaya/shared";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

// Un solo .env en la raíz del monorepo: la API y los scripts comparten configuración.
config({ path: path.join(repoRoot, ".env") });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  MONGODB_URI: z.string().default("mongodb://localhost:27017/tekzaya"),

  // Zona horaria de operación de la empresa: define cuándo corre el reloj del SLA.
  // Solo es el valor inicial; una vez sembrados los ajustes, manda la base de datos.
  COMPANY_TIMEZONE: z.string().refine(isValidTimeZone, "Zona horaria desconocida").default("America/La_Paz"),

  // Multiempresa (plan SaaS §2.2). En producción la empresa sale del subdominio
  // de ROOT_DOMAIN (`acme.tekzaya.com`). En desarrollo y pruebas, `localhost` no
  // tiene subdominios: vale `acme.localhost`, la cabecera `X-Tenant` o, si no
  // llega ninguna, DEV_TENANT.
  ROOT_DOMAIN: z.string().optional(),
  DEV_TENANT: z.string().default("demo"),

  // Adjuntos: directorio en disco FUERA de lo que sirve el servidor web. Los
  // archivos solo salen por el endpoint protegido GET /attachments/:id (spec §10.4).
  UPLOAD_DIR: z.string().default("uploads"),

  // Correo transaccional (plan SaaS §6). En desarrollo, Mailpit
  // (https://mailpit.axllent.org): bandeja web en http://localhost:8025. En las
  // pruebas no se envía nada: los correos quedan en memoria.
  SMTP_URL: z.string().default("smtp://localhost:1025"),
  MAIL_FROM: z.string().default("Tekzaya <no-responder@tekzaya.local>"),

  // Cobro (plan SaaS §7). Es un proyecto académico: la única pasarela es la
  // simulada y no se mueve dinero. Los controles de demostración (adelantar el
  // reloj de facturación, forzar un pago fallido…) se ven fuera de producción;
  // BILLING_DEMO_CONTROLS=true los enciende también en la presentación.
  BILLING_MODE: z.literal("simulated").default("simulated"),
  BILLING_DEMO_CONTROLS: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),

  // Se usan a partir de F2 y F5; opcionales para que la API arranque sin ellas.
  JWT_SECRET: z.string().min(32).optional(),
  JWT_REFRESH_SECRET: z.string().min(32).optional(),
  // Consola de plataforma (plan SaaS F5): otro secreto, para que un token de una
  // empresa nunca sirva en /platform aunque alguien lo copie a la otra cookie.
  PLATFORM_JWT_SECRET: z.string().min(32).optional(),
  CONSOLE_ORIGIN: z.string().default("http://localhost:5175"),
  // La landing (Astro) llama sin sesión a /public: precios, subdominio libre y registro.
  LANDING_ORIGIN: z.string().default("http://localhost:4321"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  ALLOWED_GOOGLE_DOMAIN: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  // Los nombres de modelo cambian con el tiempo; se puede ajustar sin tocar código.
  GEMINI_MODEL: z.string().default(DEFAULT_GEMINI_MODEL),
});

// Una variable presente pero vacía en el .env equivale a no definirla.
const rawEnv = Object.fromEntries(
  Object.entries(process.env).map(([key, value]) => [key, value === "" ? undefined : value]),
);

const parsed = envSchema.safeParse(rawEnv);

if (!parsed.success) {
  console.error("Configuración inválida en .env:");
  for (const issue of parsed.error.issues) {
    console.error(`  · ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === "production";
export { repoRoot };

// En desarrollo la aplicación arranca sin .env para no estorbar; en producción,
// firmar tokens con un secreto conocido sería un agujero, así que se exige.
const DEV_ONLY_SECRET = "tekzaya-solo-desarrollo-no-usar-en-produccion";
let warnedAboutSecrets = false;

function resolveSecret(value: string | undefined, name: string): string {
  if (value) return value;
  if (isProduction) {
    console.error(`Falta ${name} en .env y es obligatorio en producción.`);
    process.exit(1);
  }
  if (!warnedAboutSecrets) {
    console.warn("Secretos JWT de desarrollo: define JWT_SECRET y JWT_REFRESH_SECRET en .env");
    warnedAboutSecrets = true;
  }
  return `${DEV_ONLY_SECRET}-${name}`;
}

export const secrets = {
  access: resolveSecret(env.JWT_SECRET, "JWT_SECRET"),
  refresh: resolveSecret(env.JWT_REFRESH_SECRET, "JWT_REFRESH_SECRET"),
  platform: resolveSecret(env.PLATFORM_JWT_SECRET, "PLATFORM_JWT_SECRET"),
};

export const isGoogleConfigured = Boolean(env.GOOGLE_CLIENT_ID);

/**
 * Sin clave no hay IA, y eso es un modo de funcionamiento previsto, no un fallo:
 * la aplicación entera sigue siendo usable (spec §6.3).
 */
export const isAiConfigured = Boolean(env.GEMINI_API_KEY);

/** Ruta absoluta del almacén de adjuntos; relativa se resuelve desde la raíz del repo. */
export const uploadDir = path.isAbsolute(env.UPLOAD_DIR)
  ? env.UPLOAD_DIR
  : path.join(repoRoot, env.UPLOAD_DIR);

/**
 * La dirección web de una empresa (plan SaaS §2.2): `https://acme.tekzaya.com` en
 * producción y, en desarrollo, el subdominio de `localhost` sobre WEB_ORIGIN
 * (`http://acme.localhost:5173`), que los navegadores resuelven solos.
 */
export function tenantWebUrl(slug: string): string {
  const origin = new URL(env.WEB_ORIGIN);
  const host = env.ROOT_DOMAIN && isProduction ? env.ROOT_DOMAIN : origin.hostname;
  return `${origin.protocol}//${slug}.${host}${origin.port ? `:${origin.port}` : ""}`;
}
