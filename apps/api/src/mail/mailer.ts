import nodemailer, { type Transporter } from "nodemailer";
import { env, isProduction } from "../config/env";

/**
 * Correo transaccional (plan SaaS §6). En desarrollo va a Mailpit, una bandeja
 * local; cambiar a un proveedor real solo exige otro `SMTP_URL`. En las pruebas
 * nada sale del proceso: los mensajes quedan en `outbox`.
 *
 * Enviar nunca rompe la petición que lo pidió: si el servidor de correo no
 * responde, se registra y, fuera de producción, se imprime el mensaje en la
 * consola para no perder el enlace.
 */

export interface Mail {
  to: string;
  subject: string;
  /** Texto plano: lo leen todos los clientes y es lo que miran las pruebas. */
  text: string;
  html: string;
}

const outbox: Mail[] = [];

/** Solo en pruebas: los correos "enviados". */
export function sentMail(): readonly Mail[] {
  return outbox;
}

export function clearSentMail(): void {
  outbox.length = 0;
}

let transport: Transporter | null = null;

export async function sendMail(mail: Mail): Promise<void> {
  if (env.NODE_ENV === "test") {
    outbox.push(mail);
    return;
  }
  transport ??= nodemailer.createTransport(env.SMTP_URL);
  try {
    await transport.sendMail({ from: env.MAIL_FROM, ...mail });
  } catch (error) {
    console.warn(`[mail] no se pudo enviar «${mail.subject}» a ${mail.to}:`, error instanceof Error ? error.message : error);
    if (!isProduction) console.info(`[mail] contenido:\n${mail.text}`);
  }
}

// ── Plantillas ────────────────────────────────────────────────

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

interface Layout {
  /** Nombre de la empresa cuando el correo es de una; si no, Tekzaya. */
  brand?: string;
  color?: string | null;
  title: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  footnote?: string;
}

/** Un mensaje en texto y en HTML con la misma información. */
export function compose(to: string, subject: string, layout: Layout): Mail {
  const brand = layout.brand ?? "Tekzaya";
  const color = layout.color ?? "#58479d";
  const text = [
    layout.title,
    "",
    ...layout.paragraphs.flatMap((p) => [p, ""]),
    ...(layout.action ? [`${layout.action.label}: ${layout.action.url}`, ""] : []),
    ...(layout.footnote ? [layout.footnote, ""] : []),
    `— ${brand}`,
  ].join("\n");

  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#f4f3f7;font-family:system-ui,sans-serif;color:#221f2c">
<div style="max-width:520px;margin:24px auto;background:#fff;border-radius:12px;padding:28px">
<p style="margin:0 0 16px;font-weight:600;color:${escape(color)}">${escape(brand)}</p>
<h1 style="font-size:20px;margin:0 0 12px">${escape(layout.title)}</h1>
${layout.paragraphs.map((p) => `<p style="line-height:1.5;margin:0 0 12px">${escape(p)}</p>`).join("\n")}
${
  layout.action
    ? `<p style="margin:20px 0"><a href="${escape(layout.action.url)}" style="background:${escape(color)};color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${escape(layout.action.label)}</a></p>
<p style="font-size:12px;color:#6b6777;word-break:break-all">${escape(layout.action.url)}</p>`
    : ""
}
${layout.footnote ? `<p style="font-size:12px;color:#6b6777">${escape(layout.footnote)}</p>` : ""}
</div></body></html>`;

  return { to, subject, text, html };
}
