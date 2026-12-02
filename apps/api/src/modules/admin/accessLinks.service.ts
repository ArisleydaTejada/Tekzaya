import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AccessLink } from "@tekzaya/shared";
import { tenantWebUrl } from "../../config/env";
import { compose, sendMail } from "../../mail/mailer";
import { AppError } from "../../middleware/errors";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { requireTenantId } from "../../tenancy/context";

export type AccessPurpose = "invite" | "reset";

/** Una invitación puede tardar en compartirse; un restablecimiento, no debería. */
const TTL_HOURS: Record<AccessPurpose, number> = { invite: 7 * 24, reset: 2 };

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

/**
 * Genera el enlace y guarda **solo su huella**. El texto completo se devuelve una
 * vez, para que el administrador lo copie; ni el servidor ni la base pueden
 * reconstruirlo después, así que un volcado de la base no abre ninguna cuenta.
 *
 * Desde F3 además se envía por correo (`sendAccessLinkMail`); el administrador
 * lo sigue viendo para compartirlo a mano si el correo no llega.
 */
export async function issueAccessLink(
  userId: string,
  purpose: AccessPurpose,
): Promise<AccessLink> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TTL_HOURS[purpose] * 3_600_000);

  await User.updateOne(
    { _id: userId },
    {
      $set: {
        accessTokenHash: hash(token),
        accessTokenPurpose: purpose,
        accessTokenExpiresAt: expiresAt,
      },
    },
  );

  const path = purpose === "invite" ? "invitacion" : "restablecer";
  // El subdominio de la empresa: el enlace abre su login, con su marca (plan SaaS §5.1).
  const tenant = await Tenant.findById(requireTenantId("Enlace de acceso")).select("slug").lean();
  return {
    url: `${tenantWebUrl(tenant!.slug)}/${path}?token=${token}`,
    expiresAt: expiresAt.toISOString(),
  };
}

export interface ResolvedToken {
  userId: string;
  purpose: AccessPurpose;
}

/**
 * Busca por huella y compara en tiempo constante. Un token caducado o de otro
 * propósito se rechaza con el mismo mensaje que uno inventado: no hay forma de
 * distinguir "no existe" de "ya venció" probando enlaces.
 */
export async function resolveAccessToken(
  token: string,
  expected: AccessPurpose,
): Promise<ResolvedToken> {
  const invalid = new AppError(
    400,
    "invalid_token",
    "Este enlace ya no es válido. Pídele al administrador uno nuevo.",
  );

  const digest = hash(token);
  const user = await User.findOne({ accessTokenHash: digest })
    .select("+accessTokenHash accessTokenPurpose accessTokenExpiresAt status")
    .lean();

  if (!user?.accessTokenHash) throw invalid;

  const stored = Buffer.from(user.accessTokenHash, "hex");
  const given = Buffer.from(digest, "hex");
  if (stored.length !== given.length || !timingSafeEqual(stored, given)) throw invalid;

  if (user.accessTokenPurpose !== expected) throw invalid;
  if (!user.accessTokenExpiresAt || user.accessTokenExpiresAt < new Date()) throw invalid;
  if (user.status === "disabled") throw invalid;

  return { userId: String(user._id), purpose: expected };
}

/** Un enlace sirve una sola vez: al usarse deja de existir. */
export async function consumeAccessToken(userId: string): Promise<void> {
  await User.updateOne(
    { _id: userId },
    {
      $unset: { accessTokenHash: "", accessTokenPurpose: "", accessTokenExpiresAt: "" },
    },
  );
}

/** Manda el enlace a la persona, con el nombre y el color de su empresa (plan SaaS §6). */
export async function sendAccessLinkMail(
  user: { name: string; email: string },
  link: AccessLink,
  purpose: AccessPurpose,
): Promise<void> {
  const tenant = await Tenant.findById(requireTenantId("Correo")).select("name branding").lean();
  const company = tenant?.name ?? "Tekzaya";
  const hours = Math.round((new Date(link.expiresAt).getTime() - Date.now()) / 3_600_000);
  const expires = hours >= 48 ? `${Math.round(hours / 24)} días` : `${hours} horas`;
  await sendMail(
    compose(
      user.email,
      purpose === "invite" ? `Te invitaron a ${company} en Tekzaya` : "Restablece tu contraseña de Tekzaya",
      purpose === "invite"
        ? {
            brand: company,
            color: tenant?.branding?.primaryColor ?? null,
            title: `Hola, ${user.name}`,
            paragraphs: [`Te invitaron al espacio de ${company} en Tekzaya. Elige tu contraseña para entrar.`],
            action: { label: "Aceptar la invitación", url: link.url },
            footnote: `El enlace vence en ${expires}.`,
          }
        : {
            brand: company,
            color: tenant?.branding?.primaryColor ?? null,
            title: "Restablece tu contraseña",
            paragraphs: ["Pediste cambiar tu contraseña. Si no fuiste tú, ignora este mensaje: tu contraseña sigue igual."],
            action: { label: "Elegir una contraseña nueva", url: link.url },
            footnote: `El enlace vence en ${expires} y sirve una sola vez.`,
          },
    ),
  );
}
