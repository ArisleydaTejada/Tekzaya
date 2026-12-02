import {
  computeSlaTargets,
  DEFAULT_BUSINESS_HOURS,
  DEFAULT_SETTINGS,
  formatTicketNumber,
  slaStateAt,
  TICKET_STATUSES,
  type BusinessCalendar,
  type MessageType,
  type Priority,
  type Role,
  type SlaPolicy,
  type SlaState,
  type TicketStatus,
} from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import mongoose, { Types } from "mongoose";
import { env } from "../config/env";
import { Area } from "../models/area.model";
import { Counter, counterId, SEED_CLOCK_ID } from "../models/counter.model";
import { clearMaintenanceData } from "../models/maintenance.models";
import { Report } from "../models/report.model";
import { Tenant } from "../models/tenant.model";
import { runAsPlatform, runAsTenant } from "../tenancy/context";
import { alignIndexes } from "../tenancy/indexes";
import { Message } from "../models/message.model";
import { Attachment, AvailabilityLog, Notification, Settings, settingsId } from "../models/support.models";
import { Ticket } from "../models/ticket.model";
import { User } from "../models/user.model";
import { AREAS, DEMO_OPERATOR, INCIDENT_TICKETS, TICKET_TEMPLATES, USERS } from "./catalog";
import { printMaintenanceSummary, seedMaintenance } from "./maintenance";
import { createRandom } from "./random";
import type { PlanCode } from "@tekzaya/shared";
import { Invoice, Subscription, SubscriptionEvent, UsageCounter } from "../models/billing.models";
import { PlatformAudit, PlatformUser, TenantNote, TenantUsageDaily } from "../models/platform.models";
import { runPlatformSnapshot } from "../platform/snapshot";
import { assignPlan } from "../modules/billing/subscription.service";
import { AGENT_FILTER } from "../modules/billing/usage";
import { seedPlans } from "./plans";

/** Contraseña común de los datos de demostración. Cambiar antes de cualquier uso real. */
const DEMO_PASSWORD = "Tekzaya2026!";
/**
 * Una empresa por plan (plan SaaS §3.6), con los mismos nombres de áreas y
 * personas. Entrar en una y no ver nada de las otras es la prueba a simple vista
 * del aislamiento.
 */
interface Company {
  slug: string;
  name: string;
  emailDomain: string;
  totalTickets: number;
  plan: PlanCode;
  /** En su prueba gratis: es la única que ve los avisos y controles de la demostración. */
  trial?: boolean;
  /**
   * Su mes termina justo al sembrar y la renovación se rechaza: el job de
   * facturación (cada hora, al minuto 41) la deja en impago para la demostración.
   */
  expiresOnSeed?: boolean;
  /**
   * Solo estas áreas, para que la empresa quepa en su plan. Las personas de las
   * demás no se crean, salvo los solicitantes, que pasan a la primera.
   */
  areas?: string[];
}
const COMPANIES: Company[] = [
  { slug: "demo", name: "Tekzaya Demo", emailDomain: "tekzaya.com", totalTickets: 100, plan: "enterprise" },
  { slug: "riot", name: "Riot Games", emailDomain: "riot.com", totalTickets: 60, plan: "pro", expiresOnSeed: true },
  // Dentro del Básico: 2 áreas, 4 técnicos, 1 administrador y un supervisor por área.
  { slug: "epic", name: "Epic Games", emailDomain: "epicgames.com", totalTickets: 40, plan: "basic", areas: ["IT y Sistemas", "Mantenimiento"] },
  { slug: "beta", name: "Beta Industrial", emailDomain: "beta.com", totalTickets: 40, plan: "basic", trial: true },
];
const DAYS_OF_HISTORY = 90;

const random = createRandom(20260929);
const now = new Date();

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

function pickWeighted<T extends string>(weights: Partial<Record<T, number>>): T {
  const entries = Object.entries(weights) as [T, number][];
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let threshold = random() * total;
  for (const [value, weight] of entries) {
    threshold -= weight;
    if (threshold <= 0) return value;
  }
  return entries[0]![0];
}

function randomInt(min: number, max: number): number {
  return Math.floor(random() * (max - min + 1)) + min;
}

interface SeededCategory {
  _id: Types.ObjectId;
  name: string;
  isActive: boolean;
}

interface SeededArea {
  _id: Types.ObjectId;
  name: string;
  description: string;
  color: string;
  isActive: boolean;
  categories: SeededCategory[];
}

interface SeededUser {
  _id: Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  areaId: Types.ObjectId;
  role: Role;
  isAreaSupervisor: boolean;
  hasGlobalReadAccess: boolean;
  status: "active";
  availability: {
    state: "available" | "away";
    reason?: string;
    awayUntil?: Date;
  };
  lastLoginAt: Date;
}

interface SeededMessage {
  ticketId: Types.ObjectId;
  authorId: Types.ObjectId;
  type: MessageType;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

interface BuiltTicket {
  doc: Record<string, unknown>;
  id: Types.ObjectId;
  messages: SeededMessage[];
}

/** Busca un momento de creación tal que el SLA esté HOY en el estado pedido. */
function createdAtForState(
  target: SlaState,
  policy: SlaPolicy,
  calendar: BusinessCalendar,
): Date | null {
  for (let minutesAgo = 20; minutesAgo <= 60 * 24 * 12; minutesAgo += 20) {
    const candidate = new Date(now.getTime() - minutesAgo * 60_000);
    const targets = computeSlaTargets(candidate, policy.resolutionMinutes, calendar);
    if (slaStateAt(now, targets) === target) return candidate;
  }
  return null;
}

/** Todo lo de una empresa; corre dentro de su contexto. */
async function seedCompany(company: Company): Promise<void> {

  // ── Ajustes ────────────────────────────────────────────────
  const businessHours = { ...DEFAULT_BUSINESS_HOURS, timezone: env.COMPANY_TIMEZONE };
  await Settings.create({ ...DEFAULT_SETTINGS, _id: settingsId(), businessHours });
  const calendar: BusinessCalendar = { hours: businessHours, holidays: [] };
  const policies = DEFAULT_SETTINGS.slaPolicies;

  // ── Áreas ──────────────────────────────────────────────────
  const kept = company.areas;
  const areas: SeededArea[] = AREAS.filter((area) => !kept || kept.includes(area.name)).map((area) => ({
    _id: new Types.ObjectId(),
    name: area.name,
    description: area.description,
    color: area.color,
    isActive: true,
    categories: area.categories.map((name) => ({
      _id: new Types.ObjectId(),
      name,
      isActive: true,
    })),
  }));
  await Area.insertMany(areas);
  const areaByName = new Map(areas.map((area) => [area.name, area]));

  // ── Usuarios ───────────────────────────────────────────────
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const seedUsers = kept
    ? USERS.flatMap((user) =>
        kept.includes(user.areaName) ? [user] : user.role === "requester" ? [{ ...user, areaName: kept[0]! }] : [],
      )
    : USERS;
  const users: SeededUser[] = seedUsers.map((seedUser) => {
    const area = areaByName.get(seedUser.areaName)!;
    const away = seedUser.away;
    return {
      _id: new Types.ObjectId(),
      name: seedUser.name,
      email: seedUser.email.replace("@tekzaya.com", `@${company.emailDomain}`),
      passwordHash,
      areaId: area._id,
      role: seedUser.role,
      isAreaSupervisor: seedUser.isAreaSupervisor ?? false,
      hasGlobalReadAccess: seedUser.hasGlobalReadAccess ?? false,
      status: "active" as const,
      availability: away
        ? {
            state: "away" as const,
            reason: away.reason,
            awayUntil: new Date(now.getTime() + away.days * 86_400_000),
          }
        : { state: "available" as const },
      lastLoginAt: new Date(now.getTime() - randomInt(1, 72) * 3_600_000),
    };
  });
  await User.insertMany(users);

  // Quien atiende cada área; los solicitantes piden pero no reciben tickets.
  const membersByArea = new Map<string, SeededUser[]>();
  for (const user of users.filter((item) => item.role !== "requester")) {
    const key = String(user.areaId);
    membersByArea.set(key, [...(membersByArea.get(key) ?? []), user]);
  }

  await AvailabilityLog.insertMany([
    ...users
      .filter((user) => user.availability.state === "away")
      .map((user) => ({
        userId: user._id,
        state: "away",
        reason: user.availability.reason,
        from: new Date(now.getTime() - 2 * 86_400_000),
        changedById: user._id,
      })),
    // Ausencias ya terminadas, repartidas en los últimos dos meses: sin ellas, la
    // medida "Días de ausencia" y la plantilla "Ausencias frente a carga de trabajo"
    // (F7) salen en blanco, y el tramo abierto de arriba solo cubre a quien está fuera
    // hoy. La semilla es material de defensa, no relleno.
    ...users.slice(0, 5).flatMap((user, index) => {
      const startedDaysAgo = 12 + index * 9;
      const length = 2 + (index % 3);
      return [
        {
          userId: user._id,
          state: "away" as const,
          reason: index % 2 === 0 ? ("vacation" as const) : ("leave" as const),
          from: new Date(now.getTime() - startedDaysAgo * 86_400_000),
          to: new Date(now.getTime() - (startedDaysAgo - length) * 86_400_000),
          changedById: user._id,
        },
      ];
    }),
  ]);

  // ── Tickets ────────────────────────────────────────────────
  // Solo de las áreas que tiene la empresa.
  const templates = TICKET_TEMPLATES.filter((template) => areaByName.has(template.areaName));
  const built: BuiltTicket[] = [];
  let sequence = 0;

  function buildTicket(options: {
    createdAt: Date;
    status: TicketStatus;
    priority?: Priority;
    template?: (typeof TICKET_TEMPLATES)[number];
    titleOverride?: string;
    incidentGroup?: string;
  }): BuiltTicket {
    const template = options.template ?? pick(templates);
    const area = areaByName.get(template.areaName)!;
    const areaMembers = membersByArea.get(String(area._id)) ?? [];
    const priority = options.priority ?? template.priority;
    const policy = policies[priority];
    const { createdAt, status } = options;

    // El solicitante suele ser de otra área: pide ayuda al área que corresponde.
    const outsiders = users.filter((user) => !user.areaId.equals(area._id));
    const requester = random() < 0.75 ? pick(outsiders) : pick(areaMembers);
    const category = area.categories.find((c) => c.name === template.category);

    const response = computeSlaTargets(createdAt, policy.responseMinutes, calendar);
    const resolution = computeSlaTargets(createdAt, policy.resolutionMinutes, calendar);

    const assignees: SeededUser[] = [];
    if (status !== "open") {
      const candidates = areaMembers.filter((member) => !member._id.equals(requester._id));
      if (candidates.length) assignees.push(pick(candidates));
      // Algunos tickets se trabajan entre dos personas (spec §7.5).
      if (assignees.length && random() < 0.2) {
        const second = pick(candidates);
        if (!assignees.some((a) => a._id.equals(second._id))) assignees.push(second);
      }
    }

    // Nada ocurre después de ahora: un ticket reciente que responde tarde todavía
    // no ha respondido "tarde", así que la fecha se corta a un minuto atrás (sin
    // bajar de `notBefore`, para no desordenar la historia). El azar ya se tiró:
    // cortar no cambia el resto de la semilla.
    const latest = now.getTime() - 60_000;
    const past = (ms: number, notBefore: Date = createdAt) =>
      new Date(Math.max(notBefore.getTime(), Math.min(ms, latest)));

    const hasResponse = status !== "open" && status !== "assigned";
    // Un 15 % incumple el plazo de respuesta: la demo necesita rojos reales.
    const respondsLate = random() < 0.15;
    const firstResponseAt =
      hasResponse && assignees.length
        ? past(
            respondsLate
              ? response.dueAt.getTime() + randomInt(20, 180) * 60_000
              : createdAt.getTime() +
                randomInt(5, Math.max(6, policy.responseMinutes - 2)) * 60_000,
          )
        : undefined;

    const isResolved = status === "resolved" || status === "closed";
    const resolvesLate = random() < 0.12;
    const resolvedAt =
      isResolved && firstResponseAt
        ? past(
            resolvesLate
              ? resolution.dueAt.getTime() + randomInt(60, 600) * 60_000
              : firstResponseAt.getTime() + randomInt(30, 400) * 60_000,
            firstResponseAt,
          )
        : undefined;

    const closedAt =
      status === "closed" && resolvedAt ? past(resolvedAt.getTime() + 86_400_000, resolvedAt) : undefined;

    const id = new Types.ObjectId();
    sequence += 1;

    const statusHistory: { status: TicketStatus; at: Date }[] = [{ status: "open", at: createdAt }];
    if (assignees.length) {
      // Se asigna a los diez minutos, o antes si la respuesta llegó antes.
      const assignedAt = Math.min(createdAt.getTime() + 600_000, firstResponseAt?.getTime() ?? Infinity);
      statusHistory.push({ status: "assigned", at: past(assignedAt) });
    }
    if (firstResponseAt) statusHistory.push({ status: "in_progress", at: firstResponseAt });
    if (resolvedAt) statusHistory.push({ status: "resolved", at: resolvedAt });
    if (closedAt) statusHistory.push({ status: "closed", at: closedAt });
    // Los estados finales van después de lo último que pasó, no desde la creación.
    const lastAt = () => statusHistory.at(-1)!.at;
    if (status === "cancelled") {
      const cancelledAt = Math.max(createdAt.getTime() + 3_600_000, lastAt().getTime() + 1_800_000);
      statusHistory.push({ status: "cancelled", at: past(cancelledAt, lastAt()) });
    }
    if (status === "reopened") {
      // Se dio por resuelto y quien pidió lo reabrió: por eso `reopenCount` es 1.
      statusHistory.push({ status: "resolved", at: past(lastAt().getTime() + 2 * 3_600_000, lastAt()) });
      statusHistory.push({ status: "reopened", at: past(lastAt().getTime() + 3 * 3_600_000, lastAt()) });
    }

    // ── Conversación ────────────────────────────────────────
    const messages: SeededMessage[] = [
      {
        ticketId: id,
        authorId: requester._id,
        type: "public",
        body: template.description,
        createdAt,
        updatedAt: createdAt,
      },
    ];

    const owner = assignees[0];
    if (firstResponseAt && owner && template.replies[0]) {
      messages.push({
        ticketId: id,
        authorId: owner._id,
        type: "public",
        body: template.replies[0],
        createdAt: firstResponseAt,
        updatedAt: firstResponseAt,
      });
    }
    if (template.internalNotes?.[0] && owner && random() < 0.6) {
      const at = past((firstResponseAt ?? createdAt).getTime() + 900_000, firstResponseAt);
      messages.push({
        ticketId: id,
        authorId: owner._id,
        type: "internal",
        body: template.internalNotes[0],
        createdAt: at,
        updatedAt: at,
      });
    }
    if (resolvedAt && owner && template.replies[1]) {
      messages.push({
        ticketId: id,
        authorId: owner._id,
        type: "public",
        body: template.replies[1],
        createdAt: resolvedAt,
        updatedAt: resolvedAt,
      });
    }

    const lastActivityAt = new Date(
      Math.max(...messages.map((message) => message.createdAt.getTime())),
    );
    const answeredCsat = status === "closed" && closedAt !== undefined && random() < 0.65;

    const doc: Record<string, unknown> = {
      _id: id,
      number: sequence,
      title: options.titleOverride ?? template.title,
      description: template.description,
      requesterId: requester._id,
      createdById: requester._id,
      areaId: area._id,
      categoryId: category?._id,
      assigneeIds: assignees.map((a) => a._id),
      status,
      priority,
      ai: {
        suggestedAreaId: area._id,
        areaConfidence: Number((0.72 + random() * 0.27).toFixed(2)),
        suggestedPriority: priority,
        suggestedCategoryId: category?._id,
        classificationStatus: "done",
        ...(options.incidentGroup
          ? {
              incident: {
                groupId: options.incidentGroup,
                label: "Caída de red en Ventas",
                confidence: 0.86,
                status: "detected",
              },
            }
          : {}),
      },
      sla: {
        responseDueAt: response.dueAt,
        responseRiskAt: response.riskAt,
        resolutionDueAt: resolution.dueAt,
        resolutionRiskAt: resolution.riskAt,
        firstResponseAt,
        firstResponderId: firstResponseAt ? owner?._id : undefined,
        resolvedAt,
        resolvedByIds: resolvedAt ? assignees.map((a) => a._id) : [],
        closedAt,
        onHoldSince:
          status === "on_hold" ? past(now.getTime() - 6 * 3_600_000, firstResponseAt ?? createdAt) : undefined,
        pausedMs: 0,
        responseBreached: firstResponseAt ? firstResponseAt > response.dueAt : false,
        resolutionBreached: resolvedAt ? resolvedAt > resolution.dueAt : false,
      },
      ...(answeredCsat
        ? {
            csat: {
              rating: Number(pickWeighted({ "5": 45, "4": 30, "3": 15, "2": 7, "1": 3 })),
              answeredAt: past(closedAt.getTime() + 3_600_000, closedAt),
            },
          }
        : {}),
      attachmentsCount: 0,
      lastActivityAt,
      lastPublicReplyAt: firstResponseAt,
      stats: {
        reopenCount: status === "reopened" ? 1 : 0,
        transferCount: 0,
        publicMessageCount: messages.filter((m) => m.type === "public").length,
        internalMessageCount: messages.filter((m) => m.type === "internal").length,
        priorityChangedByHuman: false,
        joinRequestCount: 0,
      },
      statusHistory,
      assigneeHistory: assignees.map((a) => ({ userId: a._id, from: createdAt })),
      createdAt,
      updatedAt: lastActivityAt,
    };

    const result: BuiltTicket = { doc, id, messages };
    built.push(result);
    return result;
  }

  // La antigüedad se deriva del estado y de la prioridad, no de un rango fijo: un
  // ticket urgente vence en 4 h, así que "lleva dos días abierto" ya significa
  // vencido. Para los tickets vivos se busca la fecha que produce el estado de SLA
  // deseado, de modo que el tablero muestre una mezcla creíble y no todo en rojo.
  const FINAL_AGE_HOURS: Record<string, [number, number]> = {
    resolved: [48, 20 * 24],
    closed: [10 * 24, DAYS_OF_HISTORY * 24],
    cancelled: [10 * 24, DAYS_OF_HISTORY * 24],
  };

  for (let i = 0; i < company.totalTickets - 12; i++) {
    const status = pickWeighted<TicketStatus>({
      closed: 40,
      resolved: 22,
      cancelled: 4,
      in_progress: 12,
      open: 8,
      assigned: 6,
      on_hold: 5,
      reopened: 3,
    });
    const template = pick(templates);
    const policy = policies[template.priority];

    let createdAt: Date;
    if (status === "open" || status === "assigned") {
      // Sin primera respuesta todavía: el reloj de respuesta manda y es corto.
      createdAt = new Date(now.getTime() - randomInt(5, 120) * 60_000);
    } else if (status in FINAL_AGE_HOURS) {
      const [minHours, maxHours] = FINAL_AGE_HOURS[status]!;
      createdAt = new Date(now.getTime() - randomInt(minHours, maxHours) * 3_600_000);
    } else {
      const target = pickWeighted<SlaState>({ on_time: 60, at_risk: 25, breached: 15 });
      createdAt =
        createdAtForState(target, policy, calendar) ??
        new Date(now.getTime() - randomInt(2, 10) * 3_600_000);
    }

    buildTicket({ createdAt, status, template });
  }

  // El reparto aleatorio puede dejar algún estado sin representar; la demo los
  // necesita todos (spec §5.2). "merged" se crea aparte, con su ticket principal.
  const presentStatuses = new Set(built.map((ticket) => ticket.doc["status"] as TicketStatus));
  for (const status of TICKET_STATUSES) {
    if (status === "merged" || presentStatuses.has(status)) continue;
    buildTicket({
      createdAt: new Date(now.getTime() - randomInt(4, 100) * 3_600_000),
      status,
    });
  }

  // Tickets vivos en cada estado de SLA, para que el tablero no salga plano.
  for (const [state, count] of [
    ["at_risk", 4],
    ["breached", 3],
  ] as const) {
    for (let i = 0; i < count; i++) {
      const priority = pick<Priority>(["high", "medium", "low"]);
      const createdAt = createdAtForState(state, policies[priority], calendar);
      if (createdAt) {
        buildTicket({
          createdAt,
          status: pick<TicketStatus>(["assigned", "in_progress"]),
          priority,
        });
      }
    }
  }

  // Incidente: tres tickets del mismo síntoma dentro de 48 h (spec §6.2, IA-5).
  const incidentGroup = `inc-${now.getTime()}`;
  const wifiTemplate = TICKET_TEMPLATES.find((t) => t.title.includes("wifi en el segundo piso"))!;
  for (const [index, title] of INCIDENT_TICKETS.entries()) {
    buildTicket({
      createdAt: new Date(now.getTime() - (30 - index * 9) * 3_600_000),
      status: index === 0 ? "in_progress" : "open",
      template: wifiTemplate,
      titleOverride: title,
      incidentGroup,
    });
  }

  // Fusión de duplicados: dos tickets absorbidos por un principal (spec §7.5.1).
  const principal = buildTicket({
    createdAt: new Date(now.getTime() - 40 * 3_600_000),
    status: "in_progress",
    template: wifiTemplate,
    titleOverride: "Caída general de red en el edificio",
  });
  const duplicates = [0, 1].map((offset) =>
    buildTicket({
      createdAt: new Date(now.getTime() - (38 - offset * 3) * 3_600_000),
      status: "merged",
      template: wifiTemplate,
      titleOverride: offset === 0 ? "No carga ninguna página web" : "Internet caído en mi piso",
    }),
  );
  for (const duplicate of duplicates) {
    duplicate.doc["mergedIntoId"] = principal.id;
    duplicate.doc["mergedAt"] = new Date(now.getTime() - 20 * 3_600_000);
  }
  principal.doc["mergedTicketIds"] = duplicates.map((d) => d.id);
  principal.doc["additionalRequesterIds"] = duplicates.map((d) => d.doc["requesterId"]);

  await Ticket.insertMany(built.map((ticket) => ticket.doc));
  await Message.insertMany(built.flatMap((ticket) => ticket.messages));
  await Counter.create({ _id: counterId("ticket"), seq: sequence });

  // ── Resumen ────────────────────────────────────────────────
  const byStatus = await Ticket.aggregate<{ _id: string; count: number }>([
    { $group: { _id: "$status", count: { $sum: 1 } } },
    { $sort: { count: -1 } },
  ]);

  console.log(`\n${company.name} (${company.slug}):`);
  console.log(`  ${areas.length} áreas · ${users.length} usuarios · ${built.length} tickets`);
  console.log(`  Último ticket: ${formatTicketNumber(sequence)}`);
  console.log(`  Zona horaria de la empresa: ${businessHours.timezone}`);

  console.log("\n  Tickets por estado:");
  for (const row of byStatus) console.log(`    ${row._id.padEnd(14)} ${row.count}`);

  // Módulo 2 al final y con su propio generador aleatorio: los tickets de arriba
  // salen idénticos con o sin él.
  const maintenance = await seedMaintenance(now, { linkTickets: true });
  printMaintenanceSummary(maintenance, maintenance.workOrders);

  const at = `@${company.emailDomain}`;
  console.log("\n  Cuentas destacadas:");
  for (const [user, role] of [
    ["arisleyda.tejada", "administradora (IT y Sistemas)"],
    ["daury.guzman", "supervisor de área (IT y Sistemas)"],
    ["elena.paredes", "supervisora de RRHH, lectura global"],
    ["diego.castillo", "empleado (Ventas)"],
    ["lucia.herrera", "solicitante"],
  ] as const) {
    const email = `${user}${at}`;
    if (users.some((item) => item.email === email)) console.log(`    ${email.padEnd(32)} ${role}`);
  }
}

async function main(): Promise<void> {
  console.log(`Conectando a ${env.MONGODB_URI}`);
  await mongoose.connect(env.MONGODB_URI);

  console.log("Limpiando colecciones de todas las empresas…");
  await runAsPlatform(() =>
    Promise.all([
      Tenant.deleteMany({}),
      Area.deleteMany({}),
      User.deleteMany({}),
      Ticket.deleteMany({}),
      Message.deleteMany({}),
      Notification.deleteMany({}),
      AvailabilityLog.deleteMany({}),
      Settings.deleteMany({}),
      Counter.deleteMany({}),
      Attachment.deleteMany({}),
      Report.deleteMany({}),
      clearMaintenanceData(),
    ]),
  );
  // Una base sembrada antes de la multiempresa conserva los índices únicos
  // globales (`name_1` en áreas): la segunda empresa chocaría con ellos.
  await alignIndexes();
  await runAsPlatform(async () => {
    await Subscription.deleteMany({});
    await SubscriptionEvent.deleteMany({});
    await UsageCounter.deleteMany({});
    await Invoice.deleteMany({});
    await TenantUsageDaily.deleteMany({});
    // La semilla recrea las empresas: lo que la auditoría decía de las anteriores ya no apunta a nada.
    await PlatformAudit.deleteMany({});
    await TenantNote.deleteMany({});
  });
  await seedPlans({ overwrite: true });

  for (const company of COMPANIES) {
    const tenant = await Tenant.create({
      slug: company.slug,
      name: company.name,
      status: "active",
      timezone: env.COMPANY_TIMEZONE,
    });
    await runAsTenant(tenant._id, () => seedCompany(company));
    // La semilla escribe directo en los modelos, sin pasar por los límites: una
    // empresa puede quedar por encima de su plan, como tras bajar de plan (§4.4).
    const agents = await runAsTenant(tenant._id, async () => await User.countDocuments(AGENT_FILTER));
    await assignPlan(tenant._id, company.plan, { now, ...(company.trial ? { status: "trialing" as const } : {}) });
    if (company.expiresOnSeed) {
      const periodStart = new Date(now);
      periodStart.setUTCMonth(periodStart.getUTCMonth() - 1);
      // Con `await` dentro: una consulta de Mongoose sin esperar corre fuera del contexto de la empresa.
      await runAsTenant(tenant._id, async () => {
        await Subscription.updateOne(
          {},
          { $set: { currentPeriodStart: periodStart, currentPeriodEnd: now, forceRenewalFailure: true } },
        );
      });
    }
    console.log(
      `  plan ${company.plan}${company.trial ? " (en prueba)" : ""}${company.expiresOnSeed ? " (vence hoy, el cobro fallará)" : ""}, ${agents} técnicos`,
    );
  }

  // Referencia para `npm run seed:refresh`, que adelanta las fechas días después.
  // Es de la plataforma: todas las empresas se sembraron a la vez.
  await Counter.collection.updateOne(
    { _id: SEED_CLOCK_ID as never },
    { $set: { seq: now.getTime() } },
    { upsert: true },
  );

  // Consola de plataforma (plan SaaS F5): 8 semanas de uso para las gráficas y un
  // operador de demostración con su aplicación de códigos ya configurada.
  await runPlatformSnapshot({ days: 56, now });
  await seedDemoOperator();

  console.log(`\nContraseña de todas las cuentas: ${DEMO_PASSWORD}`);
  console.log("Sin subdominio se entra en «demo» (DEV_TENANT); las otras, en http://<slug>.localhost:5173");
  for (const company of COMPANIES.slice(1)) {
    console.log(`  ${company.name.padEnd(16)} http://${company.slug}.localhost:5173  @${company.emailDomain}`);
  }

  await mongoose.disconnect();
}

/**
 * Dueño de la consola para la demostración, con un secreto TOTP conocido: se
 * agrega a la aplicación de códigos con la clave que se imprime. Solo existe en
 * la base de desarrollo; en producción el primero se crea con `platform:operator`.
 */
async function seedDemoOperator(): Promise<void> {
  await runAsPlatform(() =>
    PlatformUser.updateOne(
      { email: DEMO_OPERATOR.email },
      {
        $set: {
          name: DEMO_OPERATOR.name,
          role: "owner",
          status: "active",
          passwordHash: bcrypt.hashSync(DEMO_PASSWORD, 10),
          totpSecret: DEMO_OPERATOR.totpSecret,
          totpEnabled: true,
          totpLastStep: 0,
          failedLoginAttempts: 0,
        },
        $unset: { lockedUntil: 1 },
      },
      { upsert: true },
    ),
  );
  console.log(`Consola (http://localhost:5175): ${DEMO_OPERATOR.email}, clave TOTP ${DEMO_OPERATOR.totpSecret}`);
}

main().catch((error: unknown) => {
  console.error("La semilla falló:", error);
  process.exit(1);
});
