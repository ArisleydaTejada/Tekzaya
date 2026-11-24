import { BILLING_READ_ONLY, BILLING_SUSPENDED, billingPhase, PLAN_OVER_LIMIT } from "@tekzaya/shared";
import type { RequestHandler } from "express";
import { AppError } from "../../middleware/errors";
import { billingNow } from "./clock";
import { refreshOverLimit } from "./overLimit";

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

/**
 * Con la cuenta bloqueada por pasarse del plan, lo que el administrador usa para
 * volver dentro: desactivar personas y áreas, dar de baja activos, pausar
 * preventivos. Cada ruta ya impide por su cuenta *subir* el uso (`assertWithinLimit`).
 */
const OVER_LIMIT_FIXES: readonly { method: string; pattern: RegExp }[] = [
  { method: "PATCH", pattern: /^\/users\/[^/]+$/ },
  { method: "PATCH", pattern: /^\/admin\/areas\/[^/]+$/ },
  { method: "POST", pattern: /^\/assets\/[^/]+\/retire$/ },
  { method: "POST", pattern: /^\/maintenance-plans\/[^/]+\/pause$/ },
];

export const billingGate: RequestHandler = (req, res, next) => {
  const tenant = res.locals.tenant;
  const phase = billingPhase(tenant.status, tenant.pastDueSince ?? null, billingNow(tenant));
  if (phase === "ok" || phase === "grace") {
    if (!tenant.overLimitSince) return next();
    return overLimitGate(req, res, next);
  }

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

/**
 * Venció el plazo tras bajar de plan y la empresa sigue por encima (§4.4): solo
 * lectura, salvo lo que reduce el uso y la facturación, para que el administrador
 * pueda ajustarse o mejorar el plan. En cuanto el uso cabe, el bloqueo se levanta.
 */
const overLimitGate: RequestHandler = (req, res, next) => {
  if (isRead(req.method) || startsWithAny(req.path, READ_ONLY_WRITES)) return next();

  const tenantId = res.locals.tenant._id;
  const isAdmin = res.locals.actor.role === "admin";
  const fixes = isAdmin && OVER_LIMIT_FIXES.some((fix) => fix.method === req.method && fix.pattern.test(req.path));
  // Al pedir `/me` se vuelve a contar (`buildMeResponse`): el aviso se va solo.
  if (fixes || startsWithAny(req.path, ALWAYS_OPEN)) return next();

  // Por si el uso ya cabe (otro administrador, la consola de plataforma…).
  refreshOverLimit(tenantId)
    .then((locked) => {
      if (!locked) return next();
      next(
        new AppError(
          403,
          PLAN_OVER_LIMIT,
          isAdmin
            ? "Tu empresa usa más de lo que permite su plan: está en solo lectura hasta que te ajustes o mejores el plan."
            : "Tu empresa usa más de lo que permite su plan y está en solo lectura. Avísale a tu administrador.",
        ),
      );
    })
    .catch(next);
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
