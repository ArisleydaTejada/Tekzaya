import { initialsOf, type MeResponse } from "@tekzaya/shared";
import { billingStateOf } from "../billing/clock";
import { refreshOverLimit } from "../billing/overLimit";
import { Area } from "../../models/area.model";
import { Asset } from "../../models/maintenance.models";
import { Tenant, type TenantDoc } from "../../models/tenant.model";
import { isPasswordExpired, passwordPolicyOf } from "../access/access.service";
import { User } from "../../models/user.model";
import { requireTenantId } from "../../tenancy/context";
import { entitlementsOf } from "../billing/entitlements";
import { AppError } from "../../middleware/errors";

export const MAX_LOGIN_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;

/** Perfil que consume la cabecera de la interfaz. Nunca incluye hash ni googleId. */
export async function buildMeResponse(userId: string): Promise<MeResponse> {
  const user = await User.findById(userId).lean();
  if (!user) throw new AppError(401, "unauthenticated", "Tu cuenta ya no existe");

  const tenantId = requireTenantId("Perfil");
  const [area, maintained, tenant, entitlements] = await Promise.all([
    Area.findById(user.areaId).lean(),
    Asset.exists({ areaId: user.areaId }),
    Tenant.findById(tenantId)
      .select("slug name auth onboarding status pastDueSince trialEndsAt billingClockOffsetDays downgradeGrace overLimitSince")
      .lean<TenantDoc>(),
    entitlementsOf(tenantId),
  ]);
  // Bloqueada por pasarse del plan: se cuenta otra vez, por si ya se ajustó.
  if (tenant?.overLimitSince && !(await refreshOverLimit(tenant._id))) tenant.overLimitSince = undefined;

  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    areaId: String(user.areaId),
    areaName: area?.name ?? "Sin área",
    maintainsAssets: user.role !== "requester" && Boolean(maintained),
    ...(tenant ? { tenant: { id: String(tenant._id), slug: tenant.slug, name: tenant.name } } : {}),
    entitlements,
    ...(tenant && isPasswordExpired(user, passwordPolicyOf(tenant, entitlements)) ? { passwordExpired: true } : {}),
    ...(user.role === "admin" && tenant?.onboarding?.startedAt && !tenant.onboarding.completedAt
      ? { onboardingPending: true }
      : {}),
    ...(tenant ? { billing: billingStateOf(tenant) } : {}),
    role: user.role ?? "employee",
    isAreaSupervisor: user.isAreaSupervisor ?? false,
    hasGlobalReadAccess: user.hasGlobalReadAccess ?? false,
    status: user.status ?? "active",
    availability: {
      state: user.availability?.state ?? "available",
      ...(user.availability?.reason ? { reason: user.availability.reason } : {}),
      ...(user.availability?.awayUntil
        ? { awayUntil: user.availability.awayUntil.toISOString() }
        : {}),
    },
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    ...(user.lastLoginAt ? { lastLoginAt: user.lastLoginAt.toISOString() } : {}),
  };
}

export { initialsOf };
