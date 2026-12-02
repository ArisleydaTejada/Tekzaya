import {
  formatTicketNumber,
  TICKET_STATUS_LABEL,
  type Actor,
  type TicketStatus,
} from "@tekzaya/shared";
import type { Types } from "mongoose";
import { tenantWebUrl } from "../../config/env";
import { compose, sendMail } from "../../mail/mailer";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { requireTenantId } from "../../tenancy/context";
import { emitTicketMessage, emitTicketUpdated } from "../../realtime/realtime";
import { availableAmong, areaMembersExcept, notify, supervisorsOf } from "../notifications/notifications.service";
import { idOf, refOf, type LeanTicket, type TicketDoc } from "./ticket.access";

/**
 * La tabla de eventos del spec §8, en un sitio. Estaba repartida entre los jobs y
 * algunas rutas; centralizar quién recibe qué es lo que permite leer la tabla del
 * spec y comprobarla línea por línea sin recorrer cinco archivos.
 *
 * Regla común: **nadie recibe el aviso de su propia acción**. Quien acaba de pulsar
 * el botón ya sabe lo que hizo, y un aviso suyo propio le entrena a ignorar la campana.
 */

/** Quién pidió el ticket: solicitante, creador y los solicitantes heredados de una fusión. */
function requesterSide(ticket: LeanTicket): string[] {
  const ref = refOf(ticket);
  return [...new Set([ref.requesterId, ref.createdById, ...(ref.additionalRequesterIds ?? [])])];
}

function without(userIds: readonly string[], actorId: string): string[] {
  return userIds.filter((id) => id !== actorId);
}

const label = (ticket: TicketDoc): string =>
  `${formatTicketNumber(ticket.get("number"))} · ${ticket.get("title")}`;

/**
 * Copia por correo de los avisos que piden actuar: un ticket nuevo en el área y
 * las respuestas entre solicitante y responsables. Un correo que no sale nunca
 * rompe la acción que lo provocó.
 */
async function mailTicket(
  userIds: readonly string[],
  ticket: TicketDoc,
  notice: { subject: string; title: string; paragraphs: string[] },
): Promise<void> {
  if (!userIds.length) return;
  try {
    const [users, tenant] = await Promise.all([
      User.find({ _id: { $in: userIds }, status: "active" }).select("email").lean(),
      Tenant.findById(requireTenantId("Correo de ticket")).select("name slug branding").lean(),
    ]);
    if (!tenant) return;
    const url = `${tenantWebUrl(tenant.slug!)}/tickets/${formatTicketNumber(ticket.get("number"))}`;
    await Promise.all(
      users.map((user) =>
        sendMail(
          compose(user.email!, notice.subject, {
            brand: tenant.name!,
            color: tenant.branding?.primaryColor ?? null,
            title: notice.title,
            paragraphs: notice.paragraphs,
            action: { label: "Abrir el ticket", url },
          }),
        ),
      ),
    );
  } catch (error) {
    console.warn("[mail] no se pudo avisar del ticket:", error instanceof Error ? error.message : error);
  }
}

/** Un extracto del mensaje para el correo, sin hacerlo kilométrico. */
const excerpt = (text: string | undefined): string[] => {
  const clean = text?.trim();
  if (!clean) return [];
  return [clean.length > 600 ? `${clean.slice(0, 600)}…` : clean];
};

/** Avisa a la sala del ticket y a la del área de que algo cambió (spec §12). */
export function broadcastTicket(ticket: TicketDoc): void {
  emitTicketUpdated({
    ticketId: String(idOf(ticket)),
    number: ticket.get("number"),
    areaId: String(ticket.get("areaId")),
    status: ticket.get("status") as TicketStatus,
    lastActivityAt: (ticket.get("lastActivityAt") as Date).toISOString(),
  });
}

export function broadcastMessage(
  ticket: TicketDoc,
  messageId: Types.ObjectId,
  type: "public" | "internal" | "system",
  at: Date,
  authorId?: string,
): void {
  emitTicketMessage(
    {
      ticketId: String(idOf(ticket)),
      number: ticket.get("number"),
      messageId: String(messageId),
      type,
      ...(authorId ? { authorId } : {}),
      createdAt: at.toISOString(),
    },
    String(ticket.get("areaId")),
  );
}

// ── Creación ──────────────────────────────────────────────────

/**
 * Un ticket nuevo lo vigila el supervisor del área; si entra como **Urgente**, lo
 * ven además todos los miembros disponibles, porque esperar al supervisor para que
 * alguien lo mire es justo lo que un urgente no puede permitirse (spec §8).
 */
export async function notifyTicketCreated(ticket: TicketDoc, actor: Actor): Promise<void> {
  const areaId = String(ticket.get("areaId"));
  const audience = new Set(await supervisorsOf(areaId));

  if (ticket.get("priority") === "urgent") {
    const members = await areaMembersExcept(areaId, [actor.id]);
    for (const id of await availableAmong(members)) audience.add(id);
  }

  await notify(without([...audience], actor.id), {
    type: "ticket_created_in_area",
    title: ticket.get("priority") === "urgent" ? "Ticket urgente en tu área" : "Nuevo ticket en tu área",
    body: label(ticket),
    ticketId: idOf(ticket),
    ticketNumber: ticket.get("number"),
  });

  // Por correo le llega a todo el que atiende el área (no solo al supervisor): así
  // nadie depende de tener la aplicación abierta para enterarse de un ticket nuevo.
  const team = new Set([...(await supervisorsOf(areaId)), ...(await areaMembersExcept(areaId, [actor.id]))]);
  await mailTicket(without([...team], actor.id), ticket, {
    subject: `${ticket.get("priority") === "urgent" ? "Urgente: n" : "N"}uevo ticket ${label(ticket)}`,
    title: ticket.get("priority") === "urgent" ? "Ticket urgente en tu área" : "Nuevo ticket en tu área",
    paragraphs: [label(ticket), ...excerpt(ticket.get("description") as string | undefined)],
  });

  // "En nombre de un compañero": la persona tiene que enterarse de que existe un
  // ticket a su nombre, porque es ella quien recibirá las respuestas (spec §5.1).
  const requesterId = String(ticket.get("requesterId"));
  if (requesterId !== actor.id) {
    const creator = await User.findById(actor.id).select("name").lean();
    await notify([requesterId], {
      type: "ticket_created_for_you",
      title: creator?.name
        ? `${creator.name} creó un ticket en tu nombre`
        : "Crearon un ticket en tu nombre",
      body: label(ticket),
      ticketId: idOf(ticket),
      ticketNumber: ticket.get("number"),
    });
  }
}

// ── Asignación ────────────────────────────────────────────────

/** Solo a los responsables **nuevos**: a quien ya lo era no le ha cambiado nada. */
export async function notifyAssigned(
  ticket: TicketDoc,
  previousIds: readonly string[],
  nextIds: readonly string[],
  actor: Actor,
): Promise<void> {
  const previous = new Set(previousIds);
  const added = without(
    nextIds.filter((id) => !previous.has(id)),
    actor.id,
  );
  if (!added.length) return;

  await notify(added, {
    type: "ticket_assigned",
    title: "Te asignaron un ticket",
    body: label(ticket),
    ticketId: idOf(ticket),
    ticketNumber: ticket.get("number"),
  });
}

// ── Conversación ──────────────────────────────────────────────

/**
 * Una respuesta pública va "al otro lado": si contesta el área, al solicitante; si
 * contesta el solicitante, a los responsables (o al supervisor si no hay ninguno,
 * porque si no el mensaje se quedaría sin destinatario).
 */
export async function notifyPublicReply(
  ticket: TicketDoc,
  actor: Actor,
  fromRequester: boolean,
  message?: string,
): Promise<void> {
  const plain = ticket.toObject() as LeanTicket;
  let audience: string[];

  if (fromRequester) {
    const assignees = refOf(plain).assigneeIds.map(String);
    audience = assignees.length ? assignees : await supervisorsOf(String(ticket.get("areaId")));
  } else {
    audience = requesterSide(plain);
  }

  await notify(without([...new Set(audience)], actor.id), {
    type: "ticket_reply",
    title: fromRequester ? "El solicitante respondió" : "Respondieron a tu ticket",
    body: label(ticket),
    ticketId: idOf(ticket),
    ticketNumber: ticket.get("number"),
  });

  // Solicitante → responsables y responsables → solicitante también por correo.
  const authorLabel = await authorName(actor);
  await mailTicket(without([...new Set(audience)], actor.id), ticket, {
    subject: `${fromRequester ? "Respuesta del solicitante" : "Respondieron a tu ticket"}: ${label(ticket)}`,
    title: fromRequester ? "El solicitante respondió" : "Respondieron a tu ticket",
    paragraphs: [
      authorLabel ? `${authorLabel} escribió en ${label(ticket)}:` : `Nueva respuesta en ${label(ticket)}:`,
      ...excerpt(message),
    ],
  });

  // Si quien contesta es del área, los demás responsables también se enteran: el solicitante
  // ya tiene su aviso, pero un compañero que lleva el mismo ticket no debe descubrir la
  // respuesta al abrirlo. Quien ya recibió el aviso de arriba no recibe un segundo.
  if (!fromRequester) {
    const requesters = new Set(requesterSide(plain));
    const colleagues = without(refOf(plain).assigneeIds.map(String), actor.id).filter((id) => !requesters.has(id));
    const name = await authorName(actor);

    await notify(colleagues, {
      type: "ticket_assignee_reply",
      title: name ? `${name} respondió en un ticket tuyo` : "Un compañero respondió en un ticket tuyo",
      body: label(ticket),
      ticketId: idOf(ticket),
      ticketNumber: ticket.get("number"),
    });
  }
}

/**
 * Una nota interna es del área, así que solo la ven quienes llevan el ticket: los demás
 * responsables. El solicitante no se entera de que existe (spec §10.4), ni el supervisor que no
 * es responsable: su bandeja ya le muestra la actividad del área.
 */
export async function notifyInternalNote(ticket: TicketDoc, actor: Actor): Promise<void> {
  const assignees = without(refOf(ticket.toObject() as LeanTicket).assigneeIds.map(String), actor.id);

  if (!assignees.length) return;
  const name = await authorName(actor);

  await notify(assignees, {
    type: "ticket_internal_note",
    title: name ? `${name} dejó una nota interna` : "Dejaron una nota interna",
    body: label(ticket),
    ticketId: idOf(ticket),
    ticketNumber: ticket.get("number"),
  });
}

async function authorName(actor: Actor): Promise<string | undefined> {
  const author = await User.findById(actor.id).select("name").lean();

  return author?.name;
}

// ── Cambios de estado ─────────────────────────────────────────

/**
 * El solicitante se entera de cada movimiento de su ticket. Tres estados tienen
 * mensaje propio porque **piden algo** de él: en espera y resuelto necesitan su
 * respuesta, y resuelto trae además la invitación a la encuesta (spec §7.6).
 */
export async function notifyStatusChange(
  ticket: TicketDoc,
  to: TicketStatus,
  actor: Actor,
): Promise<void> {
  const audience = without(requesterSide(ticket.toObject() as LeanTicket), actor.id);
  if (!audience.length) return;

  const common = {
    body: label(ticket),
    ticketId: idOf(ticket),
    ticketNumber: ticket.get("number") as number,
  };

  if (to === "on_hold") {
    await notify(audience, {
      type: "ticket_on_hold",
      title: "Necesitamos tu respuesta",
      ...common,
    });
    return;
  }

  if (to === "resolved") {
    await notify(audience, {
      type: "ticket_resolved",
      title: "Tu ticket se resolvió — cuéntanos cómo fue la atención",
      ...common,
    });
    return;
  }

  await notify(audience, {
    type: "ticket_status_changed",
    title: `Tu ticket pasó a ${TICKET_STATUS_LABEL[to]}`,
    ...common,
  });
}
