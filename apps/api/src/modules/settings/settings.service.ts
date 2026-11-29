import {
  DEFAULT_SETTINGS,
  holidayEntry,
  holidayKeys,
  type BusinessCalendar,
  type BusinessHours,
  type Priority,
  type Settings as SettingsShape,
  type SlaPolicy,
} from "@tekzaya/shared";
import { env } from "../../config/env";
import { Settings, settingsId } from "../../models/support.models";
import { Tenant } from "../../models/tenant.model";
import { currentTenantId } from "../../tenancy/context";

/**
 * Los ajustes se leen en cada creación de ticket y en cada recálculo de SLA, y
 * cambian una vez al mes como mucho. Una caché corta evita convertir el motor de
 * SLA en una consulta a la base por ticket, sin obligar a reiniciar la API cuando
 * el administrador toca la jornada.
 */
const CACHE_MS = 30_000;
/** Una entrada por empresa: cada una tiene su jornada, sus festivos y su SLA. */
const cache = new Map<string, { value: SettingsShape; at: number }>();

export async function getSettings(): Promise<SettingsShape> {
  const id = settingsId();
  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;

  const doc = await Settings.findById(id).lean();
  const value: SettingsShape = doc
    ? {
        slaPolicies: (doc.slaPolicies as SettingsShape["slaPolicies"]) ?? DEFAULT_SETTINGS.slaPolicies,
        businessHours: (doc.businessHours as BusinessHours) ?? DEFAULT_SETTINGS.businessHours,
        holidays: (doc.holidays ?? []).flatMap((item: unknown) => {
          const parsed = holidayEntry.safeParse(item);
          return parsed.success ? [parsed.data] : [];
        }),
        autoCloseResolvedDays: doc.autoCloseResolvedDays ?? DEFAULT_SETTINGS.autoCloseResolvedDays,
        onHoldReminderDays: doc.onHoldReminderDays ?? DEFAULT_SETTINGS.onHoldReminderDays,
        onHoldAutoCloseDays: doc.onHoldAutoCloseDays ?? DEFAULT_SETTINGS.onHoldAutoCloseDays,
        // Sobre los valores por defecto: una base guardada antes de A7 no trae los
        // interruptores del módulo 2, y sin ellos la IA de mantenimiento no existiría.
        aiEnabled: { ...DEFAULT_SETTINGS.aiEnabled, ...(doc.aiEnabled as Partial<SettingsShape["aiEnabled"]>) },
        incidentDetection:
          (doc.incidentDetection as SettingsShape["incidentDetection"]) ??
          DEFAULT_SETTINGS.incidentDetection,
        reportLimits:
          (doc.reportLimits as SettingsShape["reportLimits"]) ?? DEFAULT_SETTINGS.reportLimits,
        // Bases sembradas antes del módulo 2 no tienen el bloque: valen los valores por defecto.
        maintenance: maintenanceOf(doc.maintenance),
      }
    : // Empresa sin configuración guardada: los valores del spec §5.3 en su zona horaria.
      {
        ...DEFAULT_SETTINGS,
        businessHours: { ...DEFAULT_SETTINGS.businessHours, timezone: await tenantTimezone(id) },
      };

  cache.set(id, { value, at: Date.now() });
  return value;
}

/**
 * El bloque de mantenimiento guardado, sobre los valores por defecto. Las bases
 * sembradas antes de quitar la tarifa interna (plan A3) aún traen `laborRates`:
 * se descarta para que no vuelva a salir en la respuesta.
 */
function maintenanceOf(stored: unknown): SettingsShape["maintenance"] {
  const { laborRates: _dropped, ...rest } = (stored ?? {}) as Partial<SettingsShape["maintenance"]> & {
    laborRates?: unknown;
  };
  return { ...DEFAULT_SETTINGS.maintenance, ...rest };
}

async function tenantTimezone(tenantId: string): Promise<string> {
  const tenant = await Tenant.findById(tenantId).select("timezone").lean();
  return tenant?.timezone ?? env.COMPANY_TIMEZONE;
}

/** La llama el administrador al guardar la configuración (F4). Sin empresa en contexto, vacía todas. */
export function invalidateSettingsCache(): void {
  const tenantId = currentTenantId();
  if (tenantId) cache.delete(String(tenantId));
  else cache.clear();
}

export async function getCalendar(): Promise<BusinessCalendar> {
  const settings = await getSettings();
  return { hours: settings.businessHours, holidays: holidayKeys(settings.holidays) };
}

export async function slaPolicyFor(priority: Priority): Promise<SlaPolicy> {
  const settings = await getSettings();
  return settings.slaPolicies[priority] ?? DEFAULT_SETTINGS.slaPolicies[priority];
}
