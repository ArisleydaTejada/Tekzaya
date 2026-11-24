import { BILLING_READ_ONLY, FEATURE_NOT_IN_PLAN, LIMIT_REACHED, PLAN_OVER_LIMIT, type MeResponse } from "@tekzaya/shared";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiRequestError } from "../api/client";
import { ME_QUERY_KEY } from "../auth/AuthContext";
import { PLAN_PATH } from "../auth/plan";

/**
 * Al chocar con el plan (402 `limit_reached`, 403 `feature_not_in_plan`) cada
 * formulario muestra su error como siempre; esto suma un aviso con el camino
 * para mejorar el plan (plan SaaS §4.4). Al administrador, con el botón; al
 * resto, con a quién pedírselo.
 */
export function handlePlanError(error: Error, queryClient: QueryClient): void {
  if (!(error instanceof ApiRequestError)) return;

  if (
    error.code !== LIMIT_REACHED &&
    error.code !== FEATURE_NOT_IN_PLAN &&
    error.code !== BILLING_READ_ONLY &&
    error.code !== PLAN_OVER_LIMIT
  ) {
    return;
  }

  const me = queryClient.getQueryData<MeResponse | null>(ME_QUERY_KEY);
  const isAdmin = me?.role === "admin";

  // Plan SaaS F4: la cuenta está en solo lectura por un pago pendiente.
  if (error.code === BILLING_READ_ONLY) {
    toast(error.message, {
      id: "billing-read-only",
      ...(isAdmin
        ? { action: { label: "Pagar", onClick: () => window.location.assign(PLAN_PATH) } }
        : { description: "Avísale al administrador de tu empresa." }),
    });
    void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });

    return;
  }

  // Venció el plazo tras bajar de plan y la empresa sigue por encima.
  if (error.code === PLAN_OVER_LIMIT) {
    toast(error.message, {
      id: "plan-over-limit",
      ...(isAdmin ? { action: { label: "Ver mi plan", onClick: () => window.location.assign(PLAN_PATH) } } : {}),
    });
    void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });

    return;
  }

  toast(error.message, {
    id: "plan-limit",
    ...(isAdmin
      ? { action: { label: "Ver planes", onClick: () => window.location.assign(PLAN_PATH) } }
      : { description: "Pídele al administrador de tu empresa que mejore el plan." }),
  });
  // Tras un límite, el uso cambió: que la pantalla del plan no muestre datos viejos.
  void queryClient.invalidateQueries({ queryKey: ["billing"] });
}
