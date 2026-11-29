import {
  FEATURE_NOT_IN_PLAN,
  canManageSettings,
  canManageSystem,
  SYSTEM_ONLY_SETTINGS,
  updateSettingsInput,
  type UpdateSettingsInput,
} from "@tekzaya/shared";
import { Router, type RequestHandler } from "express";
import { AppError } from "../../middleware/errors";
import { validateBody } from "../../middleware/validate";
import { Settings, settingsId } from "../../models/support.models";
import { hasFeature } from "../billing/guard";
import { getSettings, invalidateSettingsCache } from "./settings.service";

const router = Router();

/** JSON con las claves ordenadas: para comparar sin que importe el orden. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/**
 * Plazos, horario y festivos propios son del plan Profesional en adelante (plan
 * SaaS §4.2). La pantalla manda la configuración entera al guardar, así que solo
 * se rechaza lo que cambia; la zona horaria es de la empresa y no del plan.
 */
function changesSlaPolicy(input: UpdateSettingsInput, current: Awaited<ReturnType<typeof getSettings>>): boolean {
  const shape = updateSettingsInput.shape;
  const differs = (next: unknown, saved: unknown) => canonical(next) !== canonical(saved);
  if (input.slaPolicies && differs(input.slaPolicies, shape.slaPolicies.parse(current.slaPolicies))) return true;
  const byDate = (list: readonly { date: string }[]) => [...list].sort((a, b) => a.date.localeCompare(b.date));
  if (input.holidays && differs(byDate(input.holidays), byDate(current.holidays))) return true;
  if (input.businessHours) {
    const { timezone: _a, ...next } = input.businessHours;
    const { timezone: _b, ...saved } = shape.businessHours.unwrap().parse(current.businessHours);
    if (differs(next, saved)) return true;
  }
  return false;
}

/**
 * El administrador y el supervisor de RRHH, igual para leer que para escribir: de
 * poco sirve esconder la opción en el menú si el endpoint sigue contando la
 * política de SLA a cualquiera que lo pida a mano (spec §4.3).
 *
 * Lo que la interfaz sí necesita para todos — qué funciones de IA hay — viaja
 * por `GET /ai/status`, que no expone nada de la configuración.
 */
const requireSettingsManager: RequestHandler = (_req, res, next) => {
  if (!canManageSettings(res.locals.actor)) {
    next(new AppError(403, "forbidden", "Necesitas permisos para cambiar la configuración"));
    return;
  }
  next();
};

router.get("/settings", requireSettingsManager, async (_req, res) => {
  res.json(await getSettings());
});

router.patch("/settings", requireSettingsManager, validateBody(updateSettingsInput), async (req, res) => {
  const input = req.body as UpdateSettingsInput;

  // RRHH no ve las funciones de IA, los límites de Reportes ni la moneda y las
  // tarifas de mantenimiento, y tampoco puede cambiarlos pidiéndolos a mano.
  if (!canManageSystem(res.locals.actor)) {
    const blocked = SYSTEM_ONLY_SETTINGS.filter((key) => input[key] !== undefined);
    if (blocked.length) {
      throw new AppError(403, "forbidden", "Las funciones de IA, los límites de Reportes y los ajustes de mantenimiento son del administrador");
    }
  }

  // Puede llegar solo uno de los dos plazos, así que se compara con el guardado.
  const current = await getSettings();
  if (changesSlaPolicy(input, current) && !(await hasFeature("customSla"))) {
    throw new AppError(
      403,
      FEATURE_NOT_IN_PLAN,
      "Los plazos, el horario y los festivos propios no están incluidos en tu plan. Mejora tu plan para cambiarlos.",
    );
  }
  const reminder = input.onHoldReminderDays ?? current.onHoldReminderDays;
  const autoClose = input.onHoldAutoCloseDays ?? current.onHoldAutoCloseDays;
  if (autoClose < reminder) {
    throw new AppError(
      400,
      "invalid_settings",
      "Cerrar un ticket en espera no puede ocurrir antes de recordar al solicitante",
    );
  }

  // Solo se escribe lo que llegó: la pantalla manda el apartado que se tocó.
  const update = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );

  await Settings.findByIdAndUpdate(settingsId(), { $set: update }, { upsert: true });
  invalidateSettingsCache();

  // Los tickets que ya existen conservan su plazo: cambiar la política no puede
  // vencer de golpe lo que ayer estaba en tiempo. Los nuevos usan la política nueva.
  res.json(await getSettings());
});

export default router;
