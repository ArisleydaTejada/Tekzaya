import { BILLING_READ_ONLY, BILLING_SUSPENDED, billingPhase } from "@tekzaya/shared";
import type { RequestHandler } from "express";
import { AppError } from "../../middleware/errors";
import { billingNow } from "./clock";

/**
 * El impago corta el uso por tramos (plan SaaS §7.6), en la API y no solo en la
 * web: días 1 a 7, todo; 8 a 14, solo lectura; desde el 15, solo el administrador
 * entra, y solo a pagar. Va después de `requireAuth`.
 */

/** Lo que sigue abierto aunque la cuenta esté en solo lectura o suspendida. */
const ALWAYS_OPEN = ["/me", "/billing", "/notifications"];
/** Escrituras que en realidad son lecturas: consultar y exportar reportes. */
const READ_ONLY_WRITES = ["/reports/query"];

const startsWithAny = (path: string, prefixes: readonly string[]) =>
  prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

const isRead = (method: string) => method === "GET" || method === "HEAD" || method === "OPTIONS";

export const billingGate: RequestHandler = (req, res, next) => {
  const tenant = res.locals.tenant;
  const phase = billingPhase(tenant.status, tenant.pastDueSince ?? null, billingNow(tenant));
  if (phase === "ok" || phase === "grace") return next();

  if (phase === "suspended") {
    if (res.locals.actor.role !== "admin") {
      return next(
        new AppError(
          403,
          BILLING_SUSPENDED,
          "El acceso de tu empresa está suspendido por un pago pendiente. Tu administrador puede reactivarlo.",
        ),
      );
    }
    if (startsWithAny(req.path, ALWAYS_OPEN)) return next();
    return next(new AppError(403, BILLING_SUSPENDED, "El acceso está suspendido: paga la factura pendiente para reactivarlo."));
  }

  // Solo lectura: ver y exportar, sin crear ni cambiar.
  if (isRead(req.method) || startsWithAny(req.path, ALWAYS_OPEN) || startsWithAny(req.path, READ_ONLY_WRITES)) {
    return next();
  }
  next(
    new AppError(
      403,
      BILLING_READ_ONLY,
      "Tu empresa está en solo lectura por un pago pendiente: puedes ver y exportar, pero no crear ni cambiar nada.",
    ),
  );
};

/** Al iniciar sesión en una empresa suspendida, solo entra el administrador (§7.6). */
export function assertCanSignIn(
  tenant: { status?: string | null; pastDueSince?: Date | null; billingClockOffsetDays?: number | null },
  role: string | null | undefined,
): void {
  const phase = billingPhase(tenant.status as never, tenant.pastDueSince ?? null, billingNow(tenant));
  if (phase === "suspended" && role !== "admin") {
    throw new AppError(
      403,
      BILLING_SUSPENDED,
      "El acceso de tu empresa está suspendido por un pago pendiente. Tu administrador puede reactivarlo.",
    );
  }
}
