import {
  LIMIT_KEYS,
  LIMIT_LABELS,
  limitFor,
  supervisorsPerArea,
  type Entitlements,
  type LimitKey,
  type UsageRow,
} from "@tekzaya/shared";
import { Area } from "../../models/area.model";
import { UsageCounter } from "../../models/billing.models";
import { Asset, MaintenancePlan } from "../../models/maintenance.models";
import { Attachment } from "../../models/support.models";
import { User } from "../../models/user.model";
import { currentTenantId } from "../../tenancy/context";
import { currentEntitlements } from "./entitlements";

/**
 * Cuánto usa la empresa en curso de cada límite de su plan (plan SaaS §4.4).
 * Todo se cuenta en vivo salvo la IA, que lleva un contador por mes.
 */

/**
 * Técnico = quien no es solicitante, ni administrador, ni supervisor de área, y
 * no está desactivado. Una invitación pendiente ya ocupa su lugar: si no, se
 * podría invitar a cualquier número de personas y pasar el límite cuando
 * aceptaran. Los solicitantes son ilimitados; los administradores y los
 * supervisores tienen su propio tope.
 */
export const AGENT_FILTER = {
  role: { $nin: ["requester", "admin"] },
  status: { $ne: "disabled" },
  isAreaSupervisor: { $ne: true },
} as const;

/** Si una persona ocupa un lugar de técnico (la misma regla que `AGENT_FILTER`). */
export function occupiesAgentSeat(user: { role?: string | null; status?: string | null; isAreaSupervisor?: boolean | null }): boolean {
  return user.role !== "requester" && user.role !== "admin" && user.status !== "disabled" && user.isAreaSupervisor !== true;
}

/** Administradores que ocupan lugar: los invitados también, como los técnicos. */
export const ADMIN_FILTER = { role: "admin", status: { $ne: "disabled" } } as const;

export function occupiesAdminSeat(user: { role?: string | null; status?: string | null }): boolean {
  return user.role === "admin" && user.status !== "disabled";
}

/** Mes del contador de consumo: `2026-11`. */
export function currentPeriod(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

async function storageBytes(): Promise<number> {
  const [row] = await Attachment.aggregate<{ total: number }>([
    { $group: { _id: null, total: { $sum: "$sizeBytes" } } },
  ]);
  return row?.total ?? 0;
}

async function aiActionsThisMonth(): Promise<number> {
  const counter = await UsageCounter.findOne({ period: currentPeriod() }).select("aiActions").lean();
  return counter?.aiActions ?? 0;
}

export async function countUsage(key: LimitKey): Promise<number> {
  switch (key) {
    case "agents":
      return User.countDocuments(AGENT_FILTER);
    case "admins":
      return User.countDocuments(ADMIN_FILTER);
    case "areas":
      return Area.countDocuments({ isActive: { $ne: false } });
    case "assets":
      // Uno dado de baja ya no se gestiona: deja libre su lugar.
      return Asset.countDocuments({ status: { $ne: "retired" } });
    case "preventivePlans":
      // Uno en pausa no genera órdenes: libera su lugar y al reanudarlo se vuelve a contar.
      return MaintenancePlan.countDocuments({ isActive: true });
    case "storage":
      return storageBytes();
    case "aiActions":
      return aiActionsThisMonth();
  }
}

export async function usageSummary(ent: Entitlements): Promise<UsageRow[]> {
  const used = await Promise.all(LIMIT_KEYS.map((key) => countUsage(key)));
  const agents = used[LIMIT_KEYS.indexOf("agents")]!;
  return LIMIT_KEYS.map((key, i) => ({
    key,
    label: LIMIT_LABELS[key],
    used: used[i]!,
    limit: limitFor(key, ent, agents),
  }));
}

/**
 * Supervisores de cada área activa frente al tope por área del plan, con la
 * misma cuenta que `assertSupervisorSlot`: los desactivados no ocupan lugar.
 */
export async function supervisorUsage(ent: Entitlements): Promise<{ limit: number | null; areas: { name: string; used: number }[] }> {
  const [areas, counts] = await Promise.all([
    Area.find({ isActive: { $ne: false } }).select("name").sort({ name: 1 }).lean(),
    User.aggregate<{ _id: unknown; n: number }>([
      { $match: { isAreaSupervisor: true, status: { $ne: "disabled" } } },
      { $group: { _id: "$areaId", n: { $sum: 1 } } },
    ]),
  ]);
  return {
    limit: supervisorsPerArea(ent),
    areas: areas.map((area) => ({
      name: area.name,
      used: counts.find((row) => String(row._id) === String(area._id))?.n ?? 0,
    })),
  };
}

/** El tope de un límite para la empresa en curso, con lo que ya usa. */
export async function limitState(key: LimitKey, ent: Entitlements): Promise<{ used: number; limit: number | null }> {
  const agents = key === "storage" && ent.limits.storageGbPerAgent > 0 ? await countUsage("agents") : 0;
  const limit = limitFor(key, ent, agents);
  return { used: limit === null ? 0 : await countUsage(key), limit };
}

// ── IA ────────────────────────────────────────────────────────

/** Cupo de IA del mes; `limit: null` = sin tope. */
export async function aiQuota(): Promise<{ used: number; limit: number | null }> {
  const ent = await currentEntitlements();
  return { used: await aiActionsThisMonth(), limit: ent.limits.aiActionsPerMonth };
}

/**
 * Reserva una acción de IA del cupo del mes; `false` si ya no quedan. Es
 * atómico: el filtro exige que quede cupo y, si el documento existe pero está
 * lleno, el `upsert` choca con el índice único y se lee como "no queda".
 *
 * Fuera de una empresa (jobs de plataforma) no se mide.
 */
export async function consumeAiAction(): Promise<boolean> {
  if (!currentTenantId()) return true;
  const { aiActionsPerMonth: limit } = (await currentEntitlements()).limits;
  if (limit === 0) return false;
  const period = currentPeriod();
  const filter = limit === null ? { period } : { period, aiActions: { $lt: limit } };
  try {
    await UsageCounter.updateOne(filter, { $inc: { aiActions: 1 } }, { upsert: true });
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}
