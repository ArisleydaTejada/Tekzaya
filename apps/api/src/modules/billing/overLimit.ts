import { LIMIT_LABELS, type Entitlements, type LimitKey } from "@tekzaya/shared";
import type { Types } from "mongoose";
import { Tenant } from "../../models/tenant.model";
import { runAsTenant } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";
import { currentEntitlements } from "./entitlements";
import { limitState } from "./usage";

/**
 * Los límites que bloquean la cuenta al vencer el plazo tras bajar de plan (§4.4).
 * Son los que el administrador puede bajar él mismo: desactivar técnicos,
 * administradores y áreas,
 * dar de baja activos y pausar preventivos. El almacenamiento (los adjuntos no se
 * borran) y la IA (se reinicia cada mes) solo frenan lo nuevo, como siempre.
 */
export const ENFORCED_LIMITS = ["agents", "admins", "areas", "assets", "preventivePlans"] as const satisfies readonly LimitKey[];

/** Los límites que la empresa en curso pasa ahora mismo. */
export async function exceededLimits(ent?: Entitlements): Promise<LimitKey[]> {
  const entitlements = ent ?? (await currentEntitlements());
  const states = await Promise.all(ENFORCED_LIMITS.map((key) => limitState(key, entitlements)));
  return ENFORCED_LIMITS.filter((_, i) => {
    const { used, limit } = states[i]!;
    return limit !== null && used > limit;
  });
}

/** «técnicos y activos»: para los avisos. */
export function describeExceeded(keys: readonly LimitKey[]): string {
  const names = keys.map((key) => LIMIT_LABELS[key].toLowerCase());
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
}

/**
 * Vuelve a contar y, si la empresa ya está dentro de su plan, levanta el bloqueo.
 * Devuelve si sigue bloqueada.
 */
export async function refreshOverLimit(tenantId: Types.ObjectId): Promise<boolean> {
  return runAsTenant(tenantId, async () => {
    if ((await exceededLimits()).length) return true;
    await Tenant.updateOne({ _id: tenantId }, { $unset: { overLimitSince: 1 } });
    invalidateTenantCache();
    return false;
  });
}
