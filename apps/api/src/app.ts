import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { env } from "./config/env";
import { requireAuth } from "./middleware/auth";
import { billingGate } from "./modules/billing/gate";
import { errorHandler, notFound } from "./middleware/errors";
import adminAreasRoutes from "./modules/admin/areas.admin.routes";
import aiRoutes from "./modules/ai/ai.routes";
import assetsRoutes from "./modules/assets/assets.routes";
import ticketLinkRoutes from "./modules/assets/ticketLink.routes";
import adminUsersRoutes from "./modules/admin/users.routes";
import areasRoutes from "./modules/areas/areas.routes";
import attachmentsRoutes from "./modules/attachments/attachments.routes";
import authRoutes from "./modules/auth/auth.routes";
import healthRoutes from "./modules/health/health.routes";
import demoRoutes from "./modules/demo/demo.routes";
import avatarRoutes from "./modules/me/avatar.routes";
import billingRoutes from "./modules/billing/billing.routes";
import { accessRouter, brandingRouter } from "./modules/access/access.routes";
import onboardingRoutes from "./modules/onboarding/onboarding.routes";
import publicRoutes from "./modules/signup/public.routes";
import meRoutes from "./modules/me/me.routes";
import notificationsRoutes from "./modules/notifications/notifications.routes";
import reportsRoutes from "./modules/reports/reports.routes";
import settingsRoutes from "./modules/settings/settings.routes";
import statsRoutes from "./modules/stats/stats.routes";
import ticketActionsRoutes from "./modules/tickets/ticketActions.routes";
import ticketsRoutes from "./modules/tickets/tickets.routes";
import sparePartsRoutes from "./modules/spareParts/spareParts.routes";
import plansRoutes from "./modules/plans/plans.routes";
import maintenanceRoutes from "./modules/maintenance/maintenance.routes";
import workOrdersRoutes from "./modules/workOrders/workOrders.routes";
import { resolveTenant } from "./tenancy/resolveTenant";
import platformAuthRoutes from "./platform/auth.routes";
import platformRoutes from "./platform/platform.routes";
import { requirePlatformAuth } from "./platform/session";
import platformTenantsRoutes from "./platform/tenants.routes";

export function createApp() {
  const app = express();

  // La landing es otro origen y registra empresas sin sesión: solo /public, y
  // sin credenciales. El CORS general no pasa por ahí: con un origen fijo, su
  // cabecera pisaría la de la landing.
  const publicCors = cors({ origin: [env.LANDING_ORIGIN, env.WEB_ORIGIN] });
  // El navegador llama por el proxy de Vite (mismo origen), pero CORS con
  // credenciales queda listo por si la web se sirve desde otro host.
  const appCors = cors({ origin: env.WEB_ORIGIN, credentials: true });
  app.use((req, res, next) => (req.path.startsWith("/api/v1/public/") ? publicCors : appCors)(req, res, next));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  app.use("/api/v1", healthRoutes);
  // La página pública pide demos sin sesión ni empresa: es de la plataforma.
  app.use("/api/v1", demoRoutes);
  // Registro y búsqueda de espacios (plan SaaS F3): de la plataforma, sin empresa.
  app.use("/api/v1", publicRoutes);

  // Consola de plataforma (plan SaaS F5, §8): otra cookie, otro secreto, siempre
  // con dos pasos. Va antes de `resolveTenant`: no es de ninguna empresa.
  app.use("/platform/v1", platformAuthRoutes);
  app.use("/platform/v1", requirePlatformAuth, platformRoutes);
  app.use("/platform/v1", requirePlatformAuth, platformTenantsRoutes);

  // De aquí en adelante todo es de una empresa: se averigua cuál y se abre su
  // contexto antes que nada, también antes de iniciar sesión (plan SaaS §3.2).
  app.use("/api/v1", resolveTenant);
  app.use("/api/v1", authRoutes);
  // El logo lo pide la pantalla de login, antes de que haya sesión.
  app.use("/api/v1", brandingRouter);

  // Todo lo que va debajo exige sesión; la autorización fina la aplica cada ruta.
  // Con un pago pendiente, `billingGate` deja la cuenta en solo lectura o
  // suspendida según el día (plan SaaS §7.6).
  const authed = [requireAuth, billingGate];
  app.use("/api/v1", ...authed, meRoutes);
  app.use("/api/v1", ...authed, avatarRoutes);
  app.use("/api/v1", ...authed, areasRoutes);
  app.use("/api/v1", ...authed, ticketsRoutes);
  app.use("/api/v1", ...authed, ticketActionsRoutes);
  app.use("/api/v1", ...authed, statsRoutes);
  app.use("/api/v1", ...authed, notificationsRoutes);
  app.use("/api/v1", ...authed, reportsRoutes);
  app.use("/api/v1", ...authed, settingsRoutes);
  app.use("/api/v1", ...authed, adminUsersRoutes);
  app.use("/api/v1", ...authed, adminAreasRoutes);
  app.use("/api/v1", ...authed, aiRoutes);
  app.use("/api/v1", ...authed, attachmentsRoutes);
  // Antes que `/assets/:id`, que si no leería "link-options" como un número.
  app.use("/api/v1", ...authed, ticketLinkRoutes);
  app.use("/api/v1", ...authed, assetsRoutes);
  app.use("/api/v1", ...authed, workOrdersRoutes);
  app.use("/api/v1", ...authed, sparePartsRoutes);
  app.use("/api/v1", ...authed, plansRoutes);
  app.use("/api/v1", ...authed, maintenanceRoutes);
  app.use("/api/v1", ...authed, billingRoutes);
  app.use("/api/v1", ...authed, accessRouter);
  app.use("/api/v1", ...authed, onboardingRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
