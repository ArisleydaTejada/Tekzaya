import cron from "node-cron";
import { wallClockIn } from "@tekzaya/shared";
import { env } from "../config/env";
import { getSettings } from "../modules/settings/settings.service";
import { runAvailabilityReturn } from "./availability.job";
import { runBillingJob } from "./billing.job";
import { forEachTenant } from "./forEachTenant";
import { recordJobRun, runPlatformSnapshot } from "../platform/snapshot";
import { runLifecycleJobs } from "./lifecycle.job";
import { runMaintenanceAlerts } from "./maintenanceAlerts.job";
import { PREVENTIVE_HOUR, runPreventiveJob } from "./preventive.job";
import { runSlaWatch } from "./sla.job";

/**
 * El planificador solo decide **cuándo**; el qué vive en funciones que reciben
 * la hora y devuelven un resumen, así que las pruebas las llaman directamente
 * sin esperar a que dé un cuarto de hora.
 */
async function safely(name: string, task: () => Promise<unknown>): Promise<void> {
  try {
    // Cada trabajo corre por empresa, con su configuración (plan SaaS §3.5).
    const result = await forEachTenant(name, task);
    console.log(`[job:${name}]`, result);
    // La consola (F5, pantalla Sistema) muestra qué empresas fallaron.
    await recordJobRun(name, Object.entries(result).flatMap(([slug, value]) => (value === "error" ? [`${slug}: falló`] : [])));
  } catch (error) {
    // Un trabajo que falla no puede tumbar el proceso: el siguiente ciclo
    // reintenta, y mientras tanto la API sigue atendiendo peticiones.
    console.error(`[job:${name}] falló:`, error);
    await recordJobRun(name, [error instanceof Error ? error.message : String(error)]);
  }
}

export function startJobs(): void {
  if (env.NODE_ENV === "test") return;

  // El SLA se mira cada 10 minutos: el plazo más corto del spec son 15 minutos
  // de respuesta para los urgentes, así que un aviso nunca llega tarde del todo.
  cron.schedule("*/10 * * * *", () => void safely("sla", () => runSlaWatch()));

  // Los cierres automáticos se cuentan en días hábiles; una pasada por hora
  // sobra y evita concentrar trabajo a medianoche.
  cron.schedule("7 * * * *", () => void safely("ciclo-de-vida", () => runLifecycleJobs()));

  cron.schedule("13 * * * *", () => void safely("disponibilidad", () => runAvailabilityReturn()));

  // Preventivos: desde las 06:00 de la empresa (plan A5). Se mira cada hora y no
  // una vez al día porque el trabajo es idempotente: si el servidor estaba
  // apagado a las 06:00, la pasada siguiente genera lo que faltó. La hora se lee
  // de Configuración, que el admin puede cambiar sin reiniciar.
  cron.schedule(
    "21 * * * *",
    () =>
      void safely("preventivos", async () => {
        const zone = (await getSettings()).businessHours.timezone;
        if (wallClockIn(new Date(), zone).hour < PREVENTIVE_HOUR) return "antes de las 06:00";
        return runPreventiveJob();
      }),
  );

  // Garantías por vencer y fallas repetidas (plan A6), con el mismo horario que los
  // preventivos: idempotente, así que una pasada perdida se recupera en la siguiente.
  cron.schedule(
    "27 * * * *",
    () =>
      void safely("alertas-de-equipos", async () => {
        const zone = (await getSettings()).businessHours.timezone;
        if (wallClockIn(new Date(), zone).hour < PREVENTIVE_HOUR) return "antes de las 06:00";
        return runMaintenanceAlerts();
      }),
  );

  // Facturación simulada (plan SaaS F4): una vez por hora aunque sea "diaria".
  // Es idempotente, así que repetirla no cobra dos veces, y un reloj adelantado
  // en la demostración se nota en la siguiente pasada.
  cron.schedule("41 * * * *", () => {
    void runBillingJob()
      .then(async (result) => {
        console.log("[job:facturacion]", result);
        await recordJobRun("facturacion", Object.entries(result).flatMap(([slug, value]) => (value === "error" ? [`${slug}: falló`] : [])));
      })
      .catch((error: unknown) => console.error("[job:facturacion] falló:", error));
  });

  // Instantáneas de uso para la consola (plan SaaS §8.3): de noche, ayer cerrado y
  // hoy en curso. Una pasada perdida se recupera en la siguiente noche.
  cron.schedule("15 2 * * *", () => {
    void runPlatformSnapshot()
      .then((result) => console.log("[job:instantaneas-de-uso]", result))
      .catch((error: unknown) => console.error("[job:instantaneas-de-uso] falló:", error));
  });

  console.log(
    "Trabajos programados activos: SLA (10 min), ciclo de vida, disponibilidad, preventivos, alertas de equipos y facturación (cada hora), instantáneas de uso (02:15)",
  );
}

export { runAvailabilityReturn, runBillingJob, runLifecycleJobs, runMaintenanceAlerts, runPreventiveJob, runSlaWatch };
