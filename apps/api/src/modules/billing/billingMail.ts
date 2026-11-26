import { tenantWebUrl } from "../../config/env";
import { compose, sendMail } from "../../mail/mailer";
import type { TenantDoc } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { notify } from "../notifications/notifications.service";

/** Dónde paga el administrador; el mismo camino que `PLAN_PATH` de la web. */
export const BILLING_PATH = "/administracion/plan";

interface BillingNotice {
  subject: string;
  title: string;
  paragraphs: string[];
  /** Texto del botón que lleva a Plan y facturación. */
  action?: string;
  /** También a la campana; los avisos de borrado van solo por correo (la empresa ya no entra). */
  inApp?: boolean;
}

/**
 * Avisos de facturación a los administradores de la empresa del contexto (plan
 * SaaS §6 y §7.6): por correo y en la campana. Un aviso que no sale no frena el
 * ciclo de facturación.
 */
export async function notifyBillingAdmins(tenant: TenantDoc, notice: BillingNotice): Promise<void> {
  try {
    const admins = await User.find({ role: "admin", status: "active" }).select("_id email").lean();
    const url = `${tenantWebUrl(tenant.slug)}${BILLING_PATH}`;
    await Promise.all(
      admins.map((admin) =>
        sendMail(
          compose(admin.email, notice.subject, {
            brand: tenant.name,
            color: tenant.branding?.primaryColor ?? null,
            title: notice.title,
            paragraphs: notice.paragraphs,
            ...(notice.action ? { action: { label: notice.action, url } } : {}),
            ...(tenant.status === "trialing" ? { footnote: "Modo demostración: no se realizan cobros reales." } : {}),
          }),
        ),
      ),
    );
    if (notice.inApp !== false) {
      await notify(
        admins.map((admin) => admin._id),
        { type: "billing", title: notice.title, body: notice.paragraphs[0] },
      );
    }
  } catch (error) {
    console.warn("[billing] no se pudo enviar el aviso:", error);
  }
}
