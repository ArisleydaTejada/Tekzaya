import {
  ACTIVE_TICKET_STATUSES,
  canAnswerCsat,
  canChangeCategory,
  canChangePriority,
  canCreateOnBehalfOf,
  canManageAssignees,
  canReadInternalNotes,
  canReplyPublicly,
  canSelfAssign,
  isAreaMember,
  canWriteInternalNote,
  computeTicketSla,
  createMessageInput,
  csatInput,
  createTicketInput,
  FINAL_TICKET_STATUSES,
  isOwnTicket,
  PRIORITIES,
  setAssigneesInput,
  TICKET_STATUSES,
  ticketListQuery,
  updateTicketInput,
  type Actor,
  type CreateMessageInput,
  type CreateTicketInput,
  type CsatInput,
  type SetAssigneesInput,
  type SystemEvent,
  type TicketListQuery,
  type TicketStatus,
  type UpdateTicketInput,
} from "@tekzaya/shared";
import { Router } from "express";
import { Types, type PipelineStage } from "mongoose";
import { AppError } from "../../middleware/errors";
import { validateBody, validateQuery } from "../../middleware/validate";
import { Area } from "../../models/area.model";
import { nextNumber } from "../../models/counter.model";
import { Message } from "../../models/message.model";
import { Ticket } from "../../models/ticket.model";
import { User } from "../../models/user.model";
import { loadLinkableAsset } from "../assets/asset.ticket";
import { bindAttachments } from "../attachments/attachments.service";
import { getCalendar, slaPolicyFor } from "../settings/settings.service";
import {
  listFilter,
  idOf,
  loadVisibleTicket,
  refOf,
  routeParam,
  type LeanTicket,
  type TicketDoc,
} from "./ticket.access";
import { csvFile, sendCsv, ticketsToCsv } from "./ticket.csv";
import {
  broadcastMessage,
  broadcastTicket,
  notifyAssigned,
  notifyInternalNote,
  notifyPublicReply,
  notifyStatusChange,
  notifyTicketCreated,
} from "./ticket.notify";
import {
  applyStatusChange,
  assertTransition,
  canApplyStatus,
  recomputeSlaForPriority,
  recordSystemEvent,
} from "./ticket.lifecycle";
import { hydrate, hydrateAuthors, toDetail, toListItem, toMessageViews } from "./ticket.view";

const router = Router();

/**
 * Orden por defecto: primero lo que sigue vivo, y dentro de eso lo que vence
 * antes. `activeRank` y `priorityRank` se calculan en la consulta en vez de
 * guardarse en el documento, para no tener que mantenerlos sincronizados.
 */
const SHORTCUT_SORTS: Record<string, Record<string, 1 | -1>> = {
  sla: { activeRank: 1, "sla.resolutionDueAt": 1, priorityRank: 1, createdAt: 1, _id: 1 },
  recent: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
};

/**
 * Columnas de la tabla. `priority` y `status` se ordenan por su posicion en el
 * ciclo de vida y no por su texto: alfabeticamente, "Alta" iria antes que
 * "Urgente" y "Abierto" antes que "En progreso", que no es lo que nadie espera
 * al pulsar la cabecera.
 */
const COLUMN_SORTS: Record<string, string> = {
  number: "number",
  title: "title",
  requester: "requesterName",
  area: "areaName",
  priority: "priorityRank",
  status: "statusRank",
  created: "createdAt",
};

/** El nombre del solicitante y el del area viven en otras colecciones. */
function joinsFor(sort: string): PipelineStage[] {
  if (sort === "requester") {
    return [
      {
        $lookup: {
          from: "users",
          localField: "requesterId",
          foreignField: "_id",
          as: "requesterDoc",
          pipeline: [{ $project: { name: 1 } }],
        },
      },
      { $addFields: { requesterName: { $first: "$requesterDoc.name" } } },
      { $unset: "requesterDoc" },
    ];
  }
  if (sort === "area") {
    return [
      {
        $lookup: {
          from: "areas",
          localField: "areaId",
          foreignField: "_id",
          as: "areaDoc",
          pipeline: [{ $project: { name: 1 } }],
        },
      },
      { $addFields: { areaName: { $first: "$areaDoc.name" } } },
      { $unset: "areaDoc" },
    ];
  }
  return [];
}

function sortStage(query: TicketListQuery): Record<string, 1 | -1> {
  const shortcut = SHORTCUT_SORTS[query.sort];
  if (shortcut) return shortcut;

  const field = COLUMN_SORTS[query.sort]!;
  const direction: 1 | -1 = query.dir === "desc" ? -1 : 1;
  // El `_id` al final hace el orden estable: sin el, dos filas empatadas pueden
  // intercambiarse entre paginas y la misma fila sale dos veces.
  return { [field]: direction, _id: direction };
}

const plainOf = (ticket: TicketDoc): LeanTicket => ticket.toObject() as LeanTicket;

async function detailOf(ticket: LeanTicket, actor: Actor) {
  const hydration = await hydrate([ticket]);
  return toDetail(ticket, hydration, actor);
}

// ── Listado ───────────────────────────────────────────────────

router.get("/tickets", validateQuery(ticketListQuery), async (_req, res) => {
  const actor = res.locals.actor;
  const query = res.locals.query as TicketListQuery;

  const [page] = await Ticket.aggregate<{
    items: LeanTicket[];
    total: { value: number }[];
  }>([
    { $match: listFilter(actor, query) },
    {
      $addFields: {
        activeRank: { $cond: [{ $in: ["$status", [...ACTIVE_TICKET_STATUSES]] }, 0, 1] },
        priorityRank: { $indexOfArray: [[...PRIORITIES], "$priority"] },
        statusRank: { $indexOfArray: [[...TICKET_STATUSES], "$status"] },
      },
    },
    ...joinsFor(query.sort),
    { $sort: sortStage(query) },
    {
      $facet: {
        items: [{ $skip: (query.page - 1) * query.limit }, { $limit: query.limit }],
        total: [{ $count: "value" }],
      },
    },
  ]);

  const items = page?.items ?? [];
  const hydration = await hydrate(items);

  res.json({
    items: items.map((ticket) => toListItem(ticket, hydration, actor)),
    total: page?.total[0]?.value ?? 0,
    page: query.page,
    limit: query.limit,
  });
});

/**
 * CSV de lo que la persona está viendo: mismos filtros, mismo alcance, mismo
 * orden. Se declara **antes** de `/tickets/:id` porque si no, Express leería
 * "export" como un identificador de ticket.
 */
router.get("/tickets/export", validateQuery(ticketListQuery), async (_req, res) => {
  const actor = res.locals.actor;
  const query = res.locals.query as TicketListQuery;

  const tickets = (await Ticket.find(listFilter(actor, query))
    .sort(query.sort === "recent" ? { createdAt: -1 } : { createdAt: 1 })
    .limit(EXPORT_LIMIT)
    .lean()) as LeanTicket[];

  sendCsv(res, "tekzaya-tickets", csvFile(await ticketsToCsv(tickets)));
});

/** Techo de filas por descarga; por encima de esto la herramienta es Reportes. */
const EXPORT_LIMIT = 5000;

// ── Creación ──────────────────────────────────────────────────

router.post("/tickets", validateBody(createTicketInput), async (req, res) => {
  const actor = res.locals.actor;
  const input = req.body as CreateTicketInput;

  const area = await Area.findById(input.areaId).lean();
  if (!area || area.isActive === false) {
    throw new AppError(422, "validation_error", "Esa área no existe o está desactivada");
  }
  if (area.receivesTickets === false) {
    throw new AppError(422, "validation_error", "Esa área no atiende tickets");
  }

  const category = input.categoryId
    ? area.categories?.find((item) => String(item._id) === input.categoryId)
    : undefined;
  if (input.categoryId && !category) {
    throw new AppError(422, "validation_error", "Esa categoría no pertenece al área elegida");
  }

  // ── En nombre de un compañero (spec §5.1) ──
  let requesterId = actor.id;
  if (input.requesterId && input.requesterId !== actor.id) {
    const target = await User.findById(input.requesterId).select("areaId status").lean();
    if (!target || target.status !== "active") {
      throw new AppError(422, "validation_error", "Esa persona no existe o no está activa");
    }
    if (!canCreateOnBehalfOf(actor, { id: input.requesterId, areaId: String(target.areaId) })) {
      throw new AppError(403, "forbidden", "Solo puedes crear tickets por compañeros de tu área");
    }
    requesterId = input.requesterId;
  }

  // ── Equipo afectado (plan A2) ──
  // Vincularlo no registra ninguna falla: la falla nace con la OT correctiva.
  const asset = input.assetId
    ? await loadLinkableAsset(input.assetId, actor, {
        areaId: input.areaId,
        requesterId,
        createdById: actor.id,
        assigneeIds: [],
        status: "open",
      })
    : null;

  // Nace en "media" y la ajusta quien lo recibe. La IA puede proponer otra, pero
  // solo cuando alguien pulsa "Clasificar con IA": crear un ticket no gasta cuota.
  // El SLA se calcula igual, así que el ticket nace con plazo (spec §6.3).
  const priority = "medium" as const;
  const [policy, calendar] = await Promise.all([slaPolicyFor(priority), getCalendar()]);
  const createdAt = new Date();
  const targets = computeTicketSla(createdAt, policy, calendar);

  const ticketId = new Types.ObjectId();
  const messageId = new Types.ObjectId();
  const attachments = await bindAttachments(input.attachmentIds, actor.id, ticketId, messageId);

  const ticket = await Ticket.create({
    _id: ticketId,
    number: await nextNumber("ticket"),
    title: input.title,
    description: input.description,
    requesterId,
    createdById: actor.id,
    areaId: input.areaId,
    ...(category ? { categoryId: category._id } : {}),
    ...(asset ? { assetId: asset._id } : {}),
    assigneeIds: [],
    status: "open",
    priority,
    ai: { classificationStatus: "pending" },
    sla: {
      responseDueAt: targets.response.dueAt,
      responseRiskAt: targets.response.riskAt,
      resolutionDueAt: targets.resolution.dueAt,
      resolutionRiskAt: targets.resolution.riskAt,
      pausedMs: 0,
    },
    attachmentsCount: attachments,
    lastActivityAt: createdAt,
    stats: { publicMessageCount: 1 },
    statusHistory: [{ status: "open", at: createdAt, byId: actor.id }],
    createdAt,
    updatedAt: createdAt,
  });

  // La descripción abre la conversación: así el hilo se lee entero de arriba abajo.
  await Message.create({
    _id: messageId,
    ticketId,
    authorId: requesterId,
    type: "public",
    body: input.description,
    attachments: input.attachmentIds,
    createdAt,
    updatedAt: createdAt,
  });

  await notifyTicketCreated(ticket as TicketDoc, actor);
  broadcastTicket(ticket as TicketDoc);

  res.status(201).json(await detailOf(plainOf(ticket), actor));
});

// ── Detalle ───────────────────────────────────────────────────

router.get("/tickets/:id", async (req, res) => {
  const actor = res.locals.actor;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);
  res.json(await detailOf(plainOf(ticket), actor));
});

/** Atajo para las rutas de la interfaz, que navegan por número (`/tickets/TK-000512`). */
router.get("/tickets/by-number/:number", async (req, res) => {
  const actor = res.locals.actor;
  const number = Number(routeParam(req.params["number"]).replace(/^tk-?/i, ""));
  if (!Number.isInteger(number) || number <= 0) {
    throw new AppError(404, "not_found", "Ese ticket no existe");
  }
  const found = await Ticket.findOne({ number }).select("_id").lean();
  if (!found) throw new AppError(404, "not_found", "Ese ticket no existe");

  const ticket = await loadVisibleTicket(String(found._id), actor);
  res.json(await detailOf(plainOf(ticket), actor));
});

// ── Cambios sobre el ticket ───────────────────────────────────

/** Nota pública escrita a raíz de un cambio (la solución al resolver, por ejemplo). */
async function recordPublicNote(
  ticket: TicketDoc,
  actor: Actor,
  body: string,
  at: Date,
  attachmentIds: readonly string[] = [],
): Promise<void> {
  const messageId = new Types.ObjectId();
  const attached = await bindAttachments(attachmentIds, actor.id, idOf(ticket), messageId);
  await Message.create({
    _id: messageId,
    ticketId: idOf(ticket),
    authorId: actor.id,
    type: "public",
    body,
    attachments: [...attachmentIds],
    createdAt: at,
    updatedAt: at,
  });
  if (attached) ticket.set("attachmentsCount", (ticket.get("attachmentsCount") ?? 0) + attached);
  ticket.set("lastPublicReplyAt", at);
  ticket.set("stats.publicMessageCount", (ticket.get("stats")?.publicMessageCount ?? 0) + 1);
  if (!ticket.get("sla")?.firstResponseAt && !isOwnTicket(actor, refOf(plainOf(ticket)))) {
    ticket.set("sla.firstResponseAt", at);
    ticket.set("sla.firstResponderId", actor.id);
    ticket.set("sla.responseBreached", at > (ticket.get("sla").responseDueAt as Date));
  }
}

router.patch("/tickets/:id", validateBody(updateTicketInput), async (req, res) => {
  const actor = res.locals.actor;
  const input = req.body as UpdateTicketInput;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);
  const before = plainOf(ticket);
  const ref = refOf(before);
  const at = new Date();
  const events: SystemEvent[] = [];

  // ── Prioridad ──
  if (input.priority && input.priority !== ticket.get("priority")) {
    if (!canChangePriority(actor, ref)) {
      throw new AppError(403, "forbidden", "Solo el supervisor del área cambia la prioridad");
    }
    events.push({
      kind: "priority_changed",
      from: ticket.get("priority"),
      to: input.priority,
      reason: input.reason!,
    });
    await recomputeSlaForPriority(ticket, input.priority);
    // Marca que lo decidió una persona: la clasificación de la IA no lo pisará.
    ticket.set("stats.priorityChangedByHuman", true);
  }

  // ── Categoría ──
  if (input.categoryId && input.categoryId !== String(ticket.get("categoryId") ?? "")) {
    if (!canChangeCategory(actor, ref)) {
      throw new AppError(403, "forbidden", "No puedes cambiar la categoría de este ticket");
    }
    const area = await Area.findById(ticket.get("areaId")).select("categories").lean();
    const category = area?.categories?.find((item) => String(item._id) === input.categoryId);
    if (!category) {
      throw new AppError(422, "validation_error", "Esa categoría no pertenece al área del ticket");
    }
    events.push({ kind: "category_changed", to: category.name ?? "" });
    ticket.set("categoryId", category._id);
  }

  // ── Estado ──
  if (input.status && input.status !== ticket.get("status")) {
    if (!canApplyStatus(actor, before, input.status)) {
      throw new AppError(403, "forbidden", "No puedes mover este ticket a ese estado");
    }
    assertTransition(ticket.get("status") as TicketStatus, input.status);

    const from = ticket.get("status") as TicketStatus;
    await applyStatusChange(ticket, input.status, actor, at);
    events.push({
      kind: "status_changed",
      from,
      to: input.status,
      ...(input.note ? { reason: input.note } : {}),
    });
    if (input.note) await recordPublicNote(ticket, actor, input.note, at, input.attachmentIds);
  }

  if (!events.length) {
    res.json(await detailOf(before, actor));
    return;
  }

  ticket.set("lastActivityAt", at);
  await ticket.save();
  for (const event of events) await recordSystemEvent(idOf(ticket), event, at);

  if (input.status && input.status !== (before["status"] as TicketStatus)) {
    await notifyStatusChange(ticket, input.status, actor);
  }
  broadcastTicket(ticket);

  res.json(await detailOf(plainOf(ticket), actor));
});

// ── Responsables ──────────────────────────────────────────────

/** Cierra el tramo anterior del historial y abre uno por cada responsable nuevo. */
function updateAssigneeHistory(ticket: TicketDoc, next: string[], at: Date): void {
  const history = ticket.get("assigneeHistory") as { userId: unknown; from: Date; to?: Date }[];
  for (const entry of history) {
    if (!entry.to && !next.includes(String(entry.userId))) entry.to = at;
  }
  const current = new Set(history.filter((entry) => !entry.to).map((entry) => String(entry.userId)));
  for (const id of next) {
    if (!current.has(id)) history.push({ userId: new Types.ObjectId(id), from: at });
  }
}

async function saveAssignees(
  ticket: TicketDoc,
  next: string[],
  actor: Actor,
  at: Date,
): Promise<void> {
  const previous = (ticket.get("assigneeIds") as unknown[]).map(String);
  ticket.set("assigneeIds", next.map((id) => new Types.ObjectId(id)));
  updateAssigneeHistory(ticket, next, at);

  // El estado sigue a los responsables: asignar saca del limbo "Abierto" y
  // quitarlos a todos lo devuelve ahí.
  const status = ticket.get("status") as TicketStatus;
  if (next.length && (status === "open" || status === "reopened")) {
    await applyStatusChange(ticket, "assigned", actor, at);
  } else if (!next.length && status === "assigned") {
    await applyStatusChange(ticket, "open", actor, at);
  }

  ticket.set("lastActivityAt", at);
  await ticket.save();

  const names = await User.find({ _id: { $in: next } })
    .select("name")
    .lean();
  await recordSystemEvent(
    idOf(ticket),
    {
      kind: "assignees_changed",
      from: String(previous.length),
      to: names.map((user) => user.name).join(", ") || "sin responsables",
    },
    at,
  );

  await notifyAssigned(ticket, previous, next, actor);
  broadcastTicket(ticket);
}

/** Si los supervisores del área toman tickets (las áreas antiguas, sí). */
async function supervisorsAttend(areaId: unknown): Promise<boolean> {
  const area = await Area.findById(areaId).select("supervisorsAttend").lean();
  return area?.supervisorsAttend !== false;
}

router.put("/tickets/:id/assignees", validateBody(setAssigneesInput), async (req, res) => {
  const actor = res.locals.actor;
  const input = req.body as SetAssigneesInput;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);

  if (!canManageAssignees(actor, refOf(plainOf(ticket)))) {
    throw new AppError(403, "forbidden", "Solo el supervisor del área asigna responsables");
  }
  const status = ticket.get("status") as string;
  if (status === "resolved" || FINAL_TICKET_STATUSES.includes(status as never)) {
    throw new AppError(409, "ticket_closed", "Un ticket resuelto o cerrado ya no cambia de responsables");
  }

  const unique = [...new Set(input.assigneeIds)];
  if (unique.length) {
    const members = await User.countDocuments({
      _id: { $in: unique },
      areaId: ticket.get("areaId"),
      status: "active",
    });
    if (members !== unique.length) {
      throw new AppError(422, "validation_error", "Solo puedes asignar a personas activas del área");
    }

    // El supervisor solo atiende si su área lo permite; quien ya estaba asignado se queda.
    const before = new Set((ticket.get("assigneeIds") as unknown[]).map(String));
    const incoming = unique.filter((id) => !before.has(id));
    if (incoming.length && !(await supervisorsAttend(ticket.get("areaId")))) {
      const supervisor = await User.findOne({ _id: { $in: incoming }, isAreaSupervisor: true }).select("name").lean();
      if (supervisor) {
        throw new AppError(422, "validation_error", `${supervisor.name} supervisa el área, y en esta área los supervisores no atienden tickets`);
      }
    }

    // Solo cuentan los que llegan nuevos: quien ya era responsable antes de
    // ausentarse sigue en la lista hasta que el supervisor decida quitarlo.
    const previous = new Set((ticket.get("assigneeIds") as unknown[]).map(String));
    const added = unique.filter((id) => !previous.has(id));
    const away = await User.find({ _id: { $in: added }, "availability.state": "away" })
      .select("name")
      .lean();
    if (away.length) {
      throw new AppError(
        422,
        "validation_error",
        `${away.map((user) => user.name).join(", ")} ${away.length === 1 ? "está ausente" : "están ausentes"} y no se le pueden asignar tickets`,
      );
    }
  }

  await saveAssignees(ticket, unique, actor, new Date());
  res.json(await detailOf(plainOf(ticket), actor));
});

router.post("/tickets/:id/take", async (req, res) => {
  const actor = res.locals.actor;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);
  const ref = refOf(plainOf(ticket));

  if (!canSelfAssign(actor, ref, { supervisorsAttend: await supervisorsAttend(ref.areaId) })) {
    throw new AppError(
      403,
      "forbidden",
      actor.isAreaSupervisor && isAreaMember(actor, ref.areaId)
        ? "En esta área los supervisores no atienden tickets"
        : "Solo el área que atiende el ticket puede tomarlo",
    );
  }
  if (FINAL_TICKET_STATUSES.includes(ref.status as never)) {
    throw new AppError(409, "invalid_transition", "Este ticket ya está cerrado");
  }
  if (ref.assigneeIds.includes(actor.id)) {
    res.json(await detailOf(plainOf(ticket), actor));
    return;
  }

  await saveAssignees(ticket, [...ref.assigneeIds, actor.id], actor, new Date());
  res.json(await detailOf(plainOf(ticket), actor));
});

// ── Conversación ──────────────────────────────────────────────

router.get("/tickets/:id/messages", async (req, res) => {
  const actor = res.locals.actor;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);
  const plain = plainOf(ticket);

  // La conversación del principal incluye la de los duplicados que absorbió: no
  // se copian mensajes, se leen donde están (spec §7.5.1).
  const mergedIds = (ticket.get("mergedTicketIds") as unknown[]) ?? [];
  const origins = new Map<string, { id: string; number: number }>();
  if (mergedIds.length) {
    const merged = await Ticket.find({ _id: { $in: mergedIds } })
      .select("number")
      .lean();
    for (const item of merged) {
      origins.set(String(item._id), { id: String(item._id), number: item.number! });
    }
  }

  // El filtro va en la consulta, no en el cliente: una nota interna que el
  // solicitante no puede leer nunca llega a salir de la base (spec §10.4).
  const filter: Record<string, unknown> = {
    ticketId: { $in: [idOf(ticket), ...mergedIds] },
  };
  if (!canReadInternalNotes(actor, refOf(plain))) filter["type"] = { $ne: "internal" };

  const messages = (await Message.find(filter).sort({ createdAt: 1, _id: 1 }).lean()) as LeanTicket[];
  const hydration = await hydrate([plain]);
  await hydrateAuthors(messages, hydration);

  res.json({ items: await toMessageViews(messages, hydration, origins) });
});

router.post("/tickets/:id/messages", validateBody(createMessageInput), async (req, res) => {
  const actor = res.locals.actor;
  const input = req.body as CreateMessageInput;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);
  const ref = refOf(plainOf(ticket));

  if (FINAL_TICKET_STATUSES.includes(ref.status as never)) {
    throw new AppError(409, "ticket_closed", "Este ticket ya está cerrado; reábrelo para continuar");
  }

  const allowed =
    input.type === "internal" ? canWriteInternalNote(actor, ref) : canReplyPublicly(actor, ref);
  if (!allowed) {
    throw new AppError(
      403,
      "forbidden",
      input.type === "internal"
        ? "Las notas internas son del área que atiende el ticket"
        : "No puedes responder en este ticket",
    );
  }

  const at = new Date();
  const messageId = new Types.ObjectId();
  const attachments = await bindAttachments(input.attachmentIds, actor.id, idOf(ticket), messageId);

  await Message.create({
    _id: messageId,
    ticketId: idOf(ticket),
    authorId: actor.id,
    type: input.type,
    body: input.body,
    attachments: input.attachmentIds,
    createdAt: at,
    updatedAt: at,
  });

  const fromRequester = isOwnTicket(actor, ref);
  const stats = ticket.get("stats") ?? {};

  if (input.type === "public") {
    ticket.set("lastPublicReplyAt", at);
    ticket.set("stats.publicMessageCount", (stats.publicMessageCount ?? 0) + 1);

    // La primera respuesta del área es la que cierra el reloj de respuesta; que
    // el solicitante añada detalles no cuenta como atención (spec §5.3).
    if (!fromRequester && !ticket.get("sla")?.firstResponseAt) {
      ticket.set("sla.firstResponseAt", at);
      ticket.set("sla.firstResponderId", actor.id);
      ticket.set("sla.responseBreached", at > (ticket.get("sla").responseDueAt as Date));
    }

    // "En espera" significa que se espera al solicitante: en cuanto contesta, el
    // ticket vuelve a estar en manos del área y el reloj se reanuda.
    if (ref.status === "on_hold" && fromRequester) {
      await applyStatusChange(ticket, "in_progress", actor, at);
      await recordSystemEvent(
        idOf(ticket),
        { kind: "status_changed", from: "on_hold", to: "in_progress", reason: "El solicitante respondió" },
        at,
      );
    }
  } else {
    ticket.set("stats.internalMessageCount", (stats.internalMessageCount ?? 0) + 1);
  }

  if (attachments) {
    ticket.set("attachmentsCount", (ticket.get("attachmentsCount") ?? 0) + attachments);
  }
  ticket.set("lastActivityAt", at);
  await ticket.save();

  // Una nota interna solo avisa a los demás responsables, nunca al solicitante, y su evento de
  // socket no entra en la sala del ticket, donde está el solicitante (spec §10.4).
  if (input.type === "public") await notifyPublicReply(ticket, actor, fromRequester, input.body);
  else await notifyInternalNote(ticket, actor);
  broadcastMessage(ticket, messageId, input.type, at, actor.id);
  broadcastTicket(ticket);

  const hydration = await hydrate([plainOf(ticket)]);
  const created = (await Message.findById(messageId).lean()) as LeanTicket;
  await hydrateAuthors([created], hydration);
  const [view] = await toMessageViews([created], hydration);

  res.status(201).json(view);
});

// ── Encuesta de satisfacción (spec §7.6) ──────────────────────

/**
 * La contesta quien pidió el ticket, una sola vez, y solo mientras está *Resuelto*:
 * al cerrarse la nota queda fija. Que el solicitante sea además del área que lo
 * atendió no le da una segunda papeleta, y nadie puntúa en nombre de otro.
 */
router.post("/tickets/:id/csat", validateBody(csatInput), async (req, res) => {
  const actor = res.locals.actor;
  const input = req.body as CsatInput;
  const ticket = await loadVisibleTicket(routeParam(req.params["id"]), actor);
  const ref = refOf(plainOf(ticket));

  if (!canAnswerCsat(actor, ref)) {
    throw new AppError(
      403,
      "forbidden",
      ref.status === "resolved"
        ? "Solo quien pidió el ticket califica la atención"
        : "La encuesta se responde mientras el ticket está resuelto",
    );
  }
  if (ticket.get("csat")?.rating) {
    throw new AppError(409, "already_answered", "Ya calificaste este ticket");
  }

  const at = new Date();
  ticket.set("csat", {
    rating: input.rating,
    ...(input.comment ? { comment: input.comment } : {}),
    answeredAt: at,
  });
  ticket.set("lastActivityAt", at);
  await ticket.save();

  // Queda en el hilo: el área ve la calificación donde ve todo lo demás, sin tener
  // que ir a un reporte para saber si el solicitante quedó conforme.
  await recordSystemEvent(
    idOf(ticket),
    {
      kind: "csat_answered",
      to: `${input.rating}/5`,
      ...(input.comment ? { reason: input.comment } : {}),
    },
    at,
  );
  broadcastTicket(ticket);

  res.json(await detailOf(plainOf(ticket), actor));
});

export default router;
