import { computeTicketSla, type OnboardingState } from "@tekzaya/shared";
import { Router } from "express";
import { Types } from "mongoose";
import { requireAdmin } from "../../middleware/auth";
import { AppError } from "../../middleware/errors";
import { Area } from "../../models/area.model";
import { Asset, AssetEvent, MaintenancePlan, WorkOrder } from "../../models/maintenance.models";
import { Message } from "../../models/message.model";
import { Notification } from "../../models/support.models";
import { Tenant } from "../../models/tenant.model";
import { Ticket } from "../../models/ticket.model";
import { User } from "../../models/user.model";
import { nextNumber } from "../../models/counter.model";
import { requireTenantId } from "../../tenancy/context";
import { todayKey } from "../assets/asset.view";
import { getCalendar, getSettings, slaPolicyFor } from "../settings/settings.service";

/**
 * Asistente de bienvenida (plan SaaS §5.4): 1) áreas, 2) invitar técnicos —los
 * dos con las rutas de siempre—, 3) datos de ejemplo opcionales, que se pueden
 * borrar sin tocar nada de lo que la empresa haya creado.
 */
const router = Router();
router.use("/onboarding", requireAdmin);

async function stateOf(): Promise<OnboardingState> {
  const tenant = await Tenant.findById(requireTenantId("Bienvenida")).select("onboarding").lean();
  const [areas, invited] = await Promise.all([
    Area.countDocuments({ isActive: { $ne: false } }),
    User.countDocuments({ role: { $ne: "admin" } }),
  ]);
  return {
    completed: Boolean(tenant?.onboarding?.completedAt),
    hasSampleData: Boolean(tenant?.onboarding?.sample?.tickets?.length || tenant?.onboarding?.sample?.assets?.length),
    areas,
    invited,
  };
}

router.get("/onboarding", async (_req, res) => {
  res.json(await stateOf());
});

router.post("/onboarding/complete", async (_req, res) => {
  await Tenant.updateOne({ _id: requireTenantId("Bienvenida") }, { $set: { "onboarding.completedAt": new Date() } });
  res.json(await stateOf());
});

const SAMPLE_ASSETS = [
  { name: "Laptop de recepción", type: "laptop", location: "Recepción" },
  { name: "Impresora del segundo piso", type: "printer", location: "Piso 2" },
  { name: "Aire acondicionado de la sala de reuniones", type: "air_conditioner", location: "Sala de reuniones" },
] as const;

const SAMPLE_TICKETS = [
  { title: "No puedo entrar al correo desde esta mañana", description: "Me pide la contraseña una y otra vez y no la acepta.", asset: null },
  { title: "La impresora del segundo piso atasca el papel", description: "Cada tres o cuatro hojas se atasca y hay que abrir la bandeja.", asset: 1 },
  { title: "El aire de la sala de reuniones gotea", description: "Cae agua sobre la mesa cuando lleva un rato encendido.", asset: 2 },
  { title: "Necesito acceso a la carpeta compartida de Ventas", description: "Empecé esta semana y no veo la carpeta del equipo.", asset: null },
] as const;

/** Siembra unos pocos tickets, activos y un preventivo para explorar la app. */
router.post("/onboarding/sample", async (req, res) => {
  const tenantId = requireTenantId("Bienvenida");
  const tenant = await Tenant.findById(tenantId).select("onboarding").lean();
  if (tenant?.onboarding?.sample?.tickets?.length) {
    throw new AppError(409, "sample_exists", "Los datos de ejemplo ya están cargados");
  }
  const actorId = res.locals.actor.id;
  // El área la elige el cliente; sin elegir, la primera que atiende tickets.
  const wanted = (req.body as { areaId?: unknown } | undefined)?.areaId;
  const serving = { isActive: { $ne: false }, receivesTickets: { $ne: false } };
  const area =
    typeof wanted === "string" && Types.ObjectId.isValid(wanted)
      ? await Area.findOne({ _id: wanted, ...serving }).select("_id").lean()
      : await Area.findOne(serving).sort({ createdAt: 1 }).select("_id").lean();
  if (!area) {
    throw new AppError(409, "no_area", wanted ? "Esa área no existe o no atiende tickets" : "Crea primero un área que atienda tickets");
  }

  const now = new Date();
  const assets = [];
  for (const sample of SAMPLE_ASSETS) {
    const _id = new Types.ObjectId();
    await Asset.create({ _id, ...sample, areaId: area._id, number: await nextNumber("asset"), status: "operational" });
    await AssetEvent.create({ assetId: _id, kind: "created", at: now, actorId, data: { status: "operational" } });
    assets.push(_id);
  }

  const [policy, calendar] = await Promise.all([slaPolicyFor("medium"), getCalendar()]);
  const tickets = [];
  for (const sample of SAMPLE_TICKETS) {
    const targets = computeTicketSla(now, policy, calendar);
    const _id = new Types.ObjectId();
    await Ticket.create({
      _id,
      number: await nextNumber("ticket"),
      title: sample.title,
      description: sample.description,
      requesterId: actorId,
      createdById: actorId,
      areaId: area._id,
      ...(sample.asset !== null ? { assetId: assets[sample.asset] } : {}),
      assigneeIds: [],
      status: "open",
      priority: "medium",
      ai: { classificationStatus: "pending" },
      sla: {
        responseDueAt: targets.response.dueAt,
        responseRiskAt: targets.response.riskAt,
        resolutionDueAt: targets.resolution.dueAt,
        resolutionRiskAt: targets.resolution.riskAt,
        pausedMs: 0,
      },
      attachmentsCount: 0,
      lastActivityAt: now,
      stats: { publicMessageCount: 1 },
      statusHistory: [{ status: "open", at: now, byId: actorId }],
    });
    await Message.create({ ticketId: _id, authorId: actorId, type: "public", body: sample.description });
    tickets.push(_id);
  }

  const settings = await getSettings();
  const today = todayKey(settings.businessHours.timezone);
  const plan = await MaintenancePlan.create({
    title: "Limpieza de filtros del aire acondicionado",
    assetId: assets[2],
    areaId: area._id,
    checklist: ["Apagar el equipo", "Lavar los filtros", "Revisar el drenaje"],
    every: 3,
    unit: "month",
    mode: "from_last",
    startsOn: today,
    nextDueAt: today,
    leadDays: settings.maintenance.preventiveLeadDays,
    isActive: true,
    createdById: actorId,
  });

  await Tenant.updateOne(
    { _id: tenantId },
    { $set: { "onboarding.sample": { tickets, assets, plans: [plan._id] } } },
  );
  res.status(201).json(await stateOf());
});

/** Borra exactamente lo que sembró el paso 3, con lo que colgaba de ello. */
router.delete("/onboarding/sample", async (_req, res) => {
  const tenantId = requireTenantId("Bienvenida");
  const tenant = await Tenant.findById(tenantId).select("onboarding").lean();
  const sample = tenant?.onboarding?.sample;
  const tickets = sample?.tickets ?? [];
  const assets = sample?.assets ?? [];
  const plans = sample?.plans ?? [];

  await Promise.all([
    Ticket.deleteMany({ _id: { $in: tickets } }),
    Message.deleteMany({ ticketId: { $in: tickets } }),
    Notification.deleteMany({ ticketId: { $in: tickets } }),
    WorkOrder.deleteMany({ $or: [{ assetId: { $in: assets } }, { planId: { $in: plans } }] }),
    MaintenancePlan.deleteMany({ _id: { $in: plans } }),
    AssetEvent.deleteMany({ assetId: { $in: assets } }),
    Asset.deleteMany({ _id: { $in: assets } }),
  ]);
  // Los vínculos de tickets reales con un activo de ejemplo se sueltan.
  await Ticket.updateMany({ assetId: { $in: assets } }, { $unset: { assetId: 1 } });
  await Tenant.updateOne({ _id: tenantId }, { $unset: { "onboarding.sample": 1 } });
  res.json(await stateOf());
});

export default router;
