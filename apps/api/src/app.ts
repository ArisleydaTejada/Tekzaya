import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import { env } from "./config/env";
import { requireAuth } from "./middleware/auth";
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

export function createApp() {
  const app = express();

  // El navegador llama por el proxy de Vite (mismo origen), pero CORS con
  // credenciales queda listo por si la web se sirve desde otro host.
  app.use(cors({ origin: env.WEB_ORIGIN, credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  app.use("/api/v1", healthRoutes);
  // La página pública pide demos sin sesión ni empresa: es de la plataforma.
  app.use("/api/v1", demoRoutes);
  // Registro y búsqueda de espacios (plan SaaS F3): de la plataforma, sin empresa.
  app.use("/api/v1", publicRoutes);

  // De aquí en adelante todo es de una empresa: se averigua cuál y se abre su
  // contexto antes que nada, también antes de iniciar sesión (plan SaaS §3.2).
  app.use("/api/v1", resolveTenant);
  app.use("/api/v1", authRoutes);
  // El logo lo pide la pantalla de login, antes de que haya sesión.
  app.use("/api/v1", brandingRouter);

  // Todo lo que va debajo exige sesión; la autorización fina la aplica cada ruta.
  app.use("/api/v1", requireAuth, meRoutes);
  app.use("/api/v1", requireAuth, avatarRoutes);
  app.use("/api/v1", requireAuth, areasRoutes);
  app.use("/api/v1", requireAuth, ticketsRoutes);
  app.use("/api/v1", requireAuth, ticketActionsRoutes);
  app.use("/api/v1", requireAuth, statsRoutes);
  app.use("/api/v1", requireAuth, notificationsRoutes);
  app.use("/api/v1", requireAuth, reportsRoutes);
  app.use("/api/v1", requireAuth, settingsRoutes);
  app.use("/api/v1", requireAuth, adminUsersRoutes);
  app.use("/api/v1", requireAuth, adminAreasRoutes);
  app.use("/api/v1", requireAuth, aiRoutes);
  app.use("/api/v1", requireAuth, attachmentsRoutes);
  // Antes que `/assets/:id`, que si no leería "link-options" como un número.
  app.use("/api/v1", requireAuth, ticketLinkRoutes);
  app.use("/api/v1", requireAuth, assetsRoutes);
  app.use("/api/v1", requireAuth, workOrdersRoutes);
  app.use("/api/v1", requireAuth, sparePartsRoutes);
  app.use("/api/v1", requireAuth, plansRoutes);
  app.use("/api/v1", requireAuth, maintenanceRoutes);
  app.use("/api/v1", requireAuth, billingRoutes);
  app.use("/api/v1", requireAuth, accessRouter);
  app.use("/api/v1", requireAuth, onboardingRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
