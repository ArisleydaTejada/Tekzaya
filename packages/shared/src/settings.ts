import { z } from "zod";
import { PRIORITIES, type Priority } from "./enums";
import { DEFAULT_MAINTENANCE_SETTINGS, maintenanceSettings } from "./maintenance/settings";

export const slaPolicy = z.object({
  responseMinutes: z.number().int().positive(),
  resolutionMinutes: z.number().int().positive(),
});
export type SlaPolicy = z.infer<typeof slaPolicy>;

/** Comprueba que sea una zona IANA real ("America/La_Paz"), no un texto cualquiera. */
export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// El SLA se mide en horario laboral, así que la jornada necesita UNA zona horaria
// única para toda la empresa: es la que decide cuándo corre el reloj. Si cada
// persona aportara la suya, el mismo ticket vencería a horas distintas según
// quién lo mirara y la métrica dejaría de significar nada.
//
// La zona de cada persona se usa solo para MOSTRAR fechas: quien trabaje desde
// otro país ve el mismo instante en su reloj local. Misma jornada, distinto reloj.
export const businessHours = z.object({
  /** Días laborables, 1 = lunes … 7 = domingo. */
  days: z.array(z.number().int().min(1).max(7)).min(1),
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
  /** Zona horaria de operación de la empresa; la configura el administrador. */
  timezone: z.string().refine(isValidTimeZone, "Zona horaria desconocida"),
});
export type BusinessHours = z.infer<typeof businessHours>;

/**
 * Un interruptor por función de IA; el administrador los apaga uno a uno. Las dos
 * últimas son del módulo 2 (plan A7). Una base guardada antes de que existieran
 * no las trae: al leerla valen encendidas, como las demás por defecto.
 */
export const aiFeatures = z.object({
  suggestArea: z.boolean(),
  classify: z.boolean(),
  summary: z.boolean(),
  autocomplete: z.boolean(),
  detectIncidents: z.boolean(),
  /** ¿Reparar o reemplazar? en la ficha del equipo. */
  replacementAdvice: z.boolean(),
  /** Estimación del costo de una reparación en la orden correctiva. */
  repairEstimate: z.boolean(),
  /** Armar un reporte a partir de lo que la persona describe. */
  reportDraft: z.boolean(),
});
export type AiFeatures = z.infer<typeof aiFeatures>;

/**
 * Un día festivo: qué se celebra y si se repite cada año. Uno anual se guarda con
 * la fecha en que se configuró, pero cuenta en ese mismo día y mes todos los años.
 */
export const holiday = z.object({
  date: z.iso.date(),
  name: z.string().trim().max(80).default(""),
  annual: z.boolean().default(false),
});
export type Holiday = z.infer<typeof holiday>;

/** Las bases anteriores guardaban solo la fecha: se leen como festivo de una vez y sin nombre. */
export const holidayEntry = z.preprocess(
  (value) => (typeof value === "string" ? { date: value } : value),
  holiday,
);

/**
 * Las claves que mira el calendario del SLA: "YYYY-MM-DD" para un festivo de una
 * vez y "MM-DD" para uno anual.
 */
export function holidayKeys(list: readonly Holiday[]): string[] {
  return list.map((item) => (item.annual ? item.date.slice(5) : item.date));
}

export const settings = z.object({
  slaPolicies: z.record(z.enum(PRIORITIES), slaPolicy),
  businessHours,
  holidays: z.array(holidayEntry),
  autoCloseResolvedDays: z.number().int().min(1),
  onHoldReminderDays: z.number().int().min(1),
  onHoldAutoCloseDays: z.number().int().min(1),
  aiEnabled: aiFeatures,
  incidentDetection: z.object({
    windowHours: z.number().int().positive(),
    minConfidence: z.number().min(0).max(1),
    minTickets: z.number().int().min(2),
  }),
  /** Límites de la sección Reportes (spec §7.7, §7.8.8). */
  reportLimits: z.object({
    maxSavedReports: z.number().int().min(1).max(200),
    maxWidgetsPerReport: z.number().int().min(1).max(24),
  }),
  /** Módulo 2: moneda, tarifas y umbrales de mantenimiento (plan A0). */
  maintenance: maintenanceSettings,
});
export type Settings = z.infer<typeof settings>;

/** Un ticket pasa a "En riesgo" al consumir el 75 % de su plazo (spec §5.3). */
export const SLA_RISK_THRESHOLD = 0.75;

/** Valores iniciales de la tabla del spec §5.3; el administrador puede editarlos. */
export const DEFAULT_SLA_POLICIES: Record<Priority, SlaPolicy> = {
  urgent: { responseMinutes: 15, resolutionMinutes: 4 * 60 },
  high: { responseMinutes: 60, resolutionMinutes: 8 * 60 },
  medium: { responseMinutes: 4 * 60, resolutionMinutes: 24 * 60 },
  low: { responseMinutes: 8 * 60, resolutionMinutes: 72 * 60 },
};

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  days: [1, 2, 3, 4, 5],
  start: "08:00",
  end: "18:00",
  // Valor inicial; el administrador lo cambia en Administración → Configuración.
  // La API lo toma de COMPANY_TIMEZONE al sembrar los ajustes.
  timezone: "America/La_Paz",
};

export const DEFAULT_SETTINGS: Settings = {
  slaPolicies: DEFAULT_SLA_POLICIES,
  businessHours: DEFAULT_BUSINESS_HOURS,
  holidays: [],
  autoCloseResolvedDays: 3,
  onHoldReminderDays: 5,
  onHoldAutoCloseDays: 10,
  aiEnabled: {
    suggestArea: true,
    classify: true,
    summary: true,
    autocomplete: true,
    detectIncidents: true,
    replacementAdvice: true,
    repairEstimate: true,
    reportDraft: true,
  },
  incidentDetection: { windowHours: 48, minConfidence: 0.6, minTickets: 3 },
  reportLimits: { maxSavedReports: 20, maxWidgetsPerReport: 12 },
  maintenance: DEFAULT_MAINTENANCE_SETTINGS,
};

/**
 * Lo que el administrador puede editar en Administración → Configuración. Todo es
 * opcional: la pantalla envía solo lo que cambió.
 */
export const updateSettingsInput = z.object({
  slaPolicies: z.record(z.enum(PRIORITIES), slaPolicy).optional(),
  businessHours: businessHours.optional(),
  holidays: z.array(holidayEntry).max(100).optional(),
  autoCloseResolvedDays: z.number().int().min(1).max(90).optional(),
  onHoldReminderDays: z.number().int().min(1).max(90).optional(),
  onHoldAutoCloseDays: z.number().int().min(1).max(180).optional(),
  aiEnabled: aiFeatures.optional(),
  reportLimits: z
    .object({
      maxSavedReports: z.number().int().min(1).max(200),
      maxWidgetsPerReport: z.number().int().min(1).max(24),
    })
    .optional(),
  maintenance: maintenanceSettings.optional(),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsInput>;
