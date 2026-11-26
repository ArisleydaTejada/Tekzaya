import {
  supervisorsPerArea,
  FEATURE_NOT_IN_PLAN,
  formatCount,
  GB,
  LIMIT_LABELS,
  LIMIT_REACHED,
  PLAN_FEATURE_LABELS,
  reachedThreshold,
  type LimitKey,
  type PlanFeature,
} from "@tekzaya/shared";
import type { RequestHandler } from "express";
import type { Types } from "mongoose";
import { AppError } from "../../middleware/errors";
import { UsageCounter } from "../../models/billing.models";
import { User } from "../../models/user.model";
import { notify } from "../notifications/notifications.service";
import { currentEntitlements } from "./entitlements";
import { currentPeriod, limitState } from "./usage";

/**
 * Cumplimiento del plan en la API (plan SaaS §4.4). Al llegar a un límite no se
 * borra ni se bloquea nada de lo que existe: solo se impide crear más.
 */

/** La función no está en el plan de la empresa → 403 `feature_not_in_plan`. */
export function requireFeature(feature: PlanFeature): RequestHandler {
  return (_req, _res, next) => {
    currentEntitlements()
      .then((ent) => {
        if (ent.features[feature]) return next();
        next(
          new AppError(
            403,
            FEATURE_NOT_IN_PLAN,
            `${PLAN_FEATURE_LABELS[feature]} no está incluido en el plan ${ent.planName}. Mejora tu plan para usarlo.`,
          ),
        );
      })
      .catch(next);
  };
}

export async function hasFeature(feature: PlanFeature): Promise<boolean> {
  return (await currentEntitlements()).features[feature];
}

function amountOf(key: LimitKey, n: number): string {
  return key === "storage" ? `${formatCount(Math.round((n / GB) * 10) / 10)} GB` : formatCount(n);
}

function describeLimit(key: LimitKey, limit: number): string {
  if (key === "storage") return `${amountOf(key, limit)} de adjuntos`;
  const noun: Record<Exclude<LimitKey, "storage">, string> = {
    agents: limit === 1 ? "técnico" : "técnicos",
    admins: limit === 1 ? "administrador" : "administradores",
    areas: limit === 1 ? "área" : "áreas",
    assets: limit === 1 ? "activo" : "activos",
    preventivePlans: limit === 1 ? "plan preventivo activo" : "planes preventivos activos",
    aiActions: limit === 1 ? "acción de IA al mes" : "acciones de IA al mes",
  };
  return `${formatCount(limit)} ${noun[key]}`;
}

/**
 * Comprueba que sumar `adding` (1 por omisión; bytes en el almacenamiento) no
 * pase el límite → 402 `limit_reached`.
 */
export async function assertWithinLimit(key: LimitKey, adding = 1): Promise<void> {
  const ent = await currentEntitlements();
  const { used, limit } = await limitState(key, ent);
  if (limit === null || used + adding <= limit) return;
  throw new AppError(
    402,
    LIMIT_REACHED,
    `Tu plan ${ent.planName} permite hasta ${describeLimit(key, limit)}. Mejora tu plan para agregar más.`,
  );
}

/**
 * Que el área admita otro supervisor (1 en Básico y Profesional, 3 en Empresa).
 * `excludeUserId` es quien se está editando, para no contarlo dos veces.
 */
export async function assertSupervisorSlot(areaId: string | Types.ObjectId, excludeUserId?: string | Types.ObjectId): Promise<void> {
  const current = await User.countDocuments({
    areaId,
    isAreaSupervisor: true,
    status: { $ne: "disabled" },
    ...(excludeUserId ? { _id: { $ne: excludeUserId } } : {}),
  });
  await assertSupervisorsFit(current + 1);
}

/** Que un área con `total` supervisores quepa en el plan. */
export async function assertSupervisorsFit(total: number): Promise<void> {
  const ent = await currentEntitlements();
  const limit = supervisorsPerArea(ent);
  if (limit === null || total <= limit) return;
  throw new AppError(
    402,
    LIMIT_REACHED,
    `Tu plan ${ent.planName} permite ${limit === 1 ? "un supervisor" : `hasta ${limit} supervisores`} por área. Mejora tu plan para agregar más.`,
  );
}

/**
 * Después de crear algo: si el uso cruzó el 80 % o el 100 %, avisa a los
 * administradores una sola vez por mes y umbral. Nunca falla la petición: un
 * aviso que no sale no debe deshacer lo que ya se guardó.
 */
export async function checkLimitAlerts(key: LimitKey): Promise<void> {
  try {
    const ent = await currentEntitlements();
    const { used, limit } = await limitState(key, ent);
    const threshold = reachedThreshold(used, limit);
    if (threshold === null || limit === null) return;

    const tag = `${key}:${threshold}`;
    // `$addToSet` con el filtro en negativo: solo una petición gana el aviso.
    const result = await UsageCounter.updateOne(
      { period: currentPeriod(), alertsSent: { $ne: tag } },
      { $addToSet: { alertsSent: tag } },
      { upsert: true },
    ).catch((error: { code?: number }) => {
      if (error.code === 11000) return { modifiedCount: 0, upsertedCount: 0 };
      throw error;
    });
    if (!result.modifiedCount && !result.upsertedCount) return;

    const admins = await User.find({ role: "admin", status: "active" }).select("_id").lean();
    const label = LIMIT_LABELS[key].toLowerCase();
    await notify(
      admins.map((admin) => admin._id),
      threshold === 100
        ? {
            type: "plan_limit",
            title: `Llegaste al límite de ${label}`,
            body: `Tu plan ${ent.planName} permite hasta ${describeLimit(key, limit)}. Mejora tu plan para seguir creando.`,
          }
        : {
            type: "plan_limit",
            title: `Usas el ${threshold} % de ${label}`,
            body: `Llevas ${amountOf(key, used)} de ${amountOf(key, limit)} en tu plan ${ent.planName}.`,
          },
    );
  } catch (error) {
    console.warn("[billing] no se pudo revisar el aviso de límite:", error);
  }
}
