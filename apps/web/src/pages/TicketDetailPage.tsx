import {
  ALLOWED_ATTACHMENT_MIME,
  ASSET_TYPE_LABEL,
  formatAssetNumber,
  formatTicketNumber,
  formatWorkOrderNumber,
  isSettledStatus,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  PRIORITIES,
  PRIORITY_LABEL,
  TICKET_STATUS_LABEL,
  WORK_ORDER_TYPE_LABEL,
  type Area,
  type Attachment,
  type DuplicateCandidate,
  type MessageView,
  type Priority,
  type TicketDetail,
  type TicketStatus,
  TICKET_STATUSES,
} from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  aiKeys,
  autocomplete,
  classifyTicket,
  detectIncident,
  dismissIncident,
  getAiStatus,
  getSummary,
  regenerateSummary,
} from "../api/ai";
import {
  areaKeys,
  attachmentUrl,
  createMessage,
  getTicketByNumber,
  listAreaWorkload,
  listAreas,
  listDuplicateCandidates,
  listMessages,
  lookupMergeCandidate,
  mergeTickets,
  requestJoin,
  setAssignees,
  takeTicket,
  ticketKeys,
  transferTicket,
  unmergeTicket,
  updateTicket,
  uploadAttachment,
} from "../api/tickets";
import { answerCsat } from "../api/stats";
import { assetKeys, createWorkOrderFromTicket, linkTicketAsset } from "../api/assets";
import { AssetPicker } from "../components/AssetPicker";
import { AssetStatusBadge } from "../components/assets";
import { WorkOrderStatusBadge } from "../components/workOrders";
import { RecordCard } from "../components/RecordCard";
import { ActionButton, ActionLink } from "../components/ActionButton";
import { useAuth } from "../auth/AuthContext";
import { useWatchTicket } from "../realtime/RealtimeContext";
import { Avatar, AvatarStack } from "../components/Avatar";
import { AreaTag, PriorityBadge, SlaTag, StatusBadge } from "../components/badges";
import { SlaTimeline } from "../components/SlaTimeline";
import {
  AlertIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  LockIcon,
  MergeIcon,
  PaperclipIcon,
  SparkleIcon,
  StarIcon,
  SummaryIcon,
  WrenchIcon,
  XIcon,
} from "../components/icons";
import { AwayTag, LoadBar } from "../components/Workload";
import { MemberOrderToggle, sortMembers, type MemberOrder } from "../components/MemberOrder";
import { DropdownMenu, type DropdownItem } from "../components/DropdownMenu";
import { Modal } from "../components/Modal";
import { Plate } from "../components/Plate";
import { formatBytes, formatDateTime, formatWhen } from "../lib/format";
import { oneOf } from "../lib/oneOf";
import { useMediaQuery } from "../lib/useMediaQuery";

/** Estados a los que se puede saltar desde el desplegable; el servidor valida el resto. */
/**
 * Repite `ALLOWED_TRANSITIONS` de la API (`ticket.lifecycle.ts`) para no ofrecer
 * lo que el servidor rechazaría.
 */
const SEND_AS_TARGETS = ["in_progress", "on_hold", "resolved"] as const satisfies readonly TicketStatus[];

const SEND_AS_FROM: Partial<Record<TicketStatus, readonly TicketStatus[]>> = {
  open: ["in_progress", "on_hold"],
  assigned: ["in_progress", "on_hold", "resolved"],
  in_progress: ["on_hold", "resolved"],
  on_hold: ["in_progress", "resolved"],
  reopened: ["in_progress", "on_hold", "resolved"],
};

function sendAsTargets(current: TicketStatus): TicketStatus[] {
  const allowed = SEND_AS_FROM[current] ?? [];

  return SEND_AS_TARGETS.filter((status) => allowed.includes(status));
}

/** «Enviar» con un desplegable para enviar y cambiar el estado a la vez. */
function SendButton({
  disabled,
  pending,
  targets,
  onSend,
  onSendAs,
}: {
  disabled: boolean;
  pending: boolean;
  targets: TicketStatus[];
  onSend: () => void;
  onSendAs: (status: TicketStatus) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const base = "bg-accent text-xs font-semibold text-white hover:bg-accent-dim disabled:opacity-50";

  if (targets.length === 0) {
    return (
      <button onClick={onSend} disabled={disabled} className={`rounded-lg px-3 py-1.5 ${base}`}>
        {pending ? "Enviando…" : "Enviar"}
      </button>
    );
  }

  return (
    <div className="relative flex">
      <button onClick={onSend} disabled={disabled} className={`rounded-l-lg px-3 py-1.5 ${base}`}>
        {pending ? "Enviando…" : "Enviar"}
      </button>
      <button
        onClick={() => setMenuOpen((v) => !v)}
        disabled={disabled}
        aria-label="Enviar y cambiar el estado"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={`flex items-center rounded-r-lg border-l border-white/25 px-1.5 ${base}`}
      >
        <ChevronDownIcon className={`h-3.5 w-3.5 transition-transform ${menuOpen ? "rotate-180" : ""}`} />
      </button>
      {menuOpen && (
        <>
          <button
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setMenuOpen(false)}
            aria-label="Cerrar menú"
            tabIndex={-1}
          />
          <div
            role="menu"
            className="absolute bottom-full right-0 z-50 mb-2 w-56 rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] p-1.5 shadow-[var(--content-shadow)]"
            onKeyDown={(event) => {
              if (event.key === "Escape") setMenuOpen(false);
            }}
          >
            {targets.map((status) => (
              <button
                key={status}
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onSendAs(status);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
              >
                <span
                  className="h-3 w-3 shrink-0 rounded-[3px] border"
                  style={{ background: `var(--st-${status}-ink)`, borderColor: `var(--st-${status}-border)` }}
                  aria-hidden="true"
                />
                <span>
                  Enviar como <span className="font-semibold">{TICKET_STATUS_LABEL[status]}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const STATUS_OPTIONS: TicketStatus[] = [
  "open",
  "assigned",
  "in_progress",
  "on_hold",
  "resolved",
  "closed",
  "reopened",
  "cancelled",
];

export default function TicketDetailPage() {
  const { number = "" } = useParams();
  const queryClient = useQueryClient();
  const { me } = useAuth();
  // Con la columna lateral a la vista (`xl`), los datos van en ella; si no, plegados bajo la cabecera.
  const wide = useMediaQuery("(min-width: 80rem)");

  // Nada en esta página decide permisos por su cuenta: `ticket.permissions` viene
  // resuelto por el servidor, que es quien vuelve a comprobarlos en cada llamada.
  const ticketQuery = useQuery({
    queryKey: ticketKeys.detail(number),
    queryFn: () => getTicketByNumber(number),
    retry: false,
  });

  const ticket = ticketQuery.data;

  const messagesQuery = useQuery({
    queryKey: ticketKeys.messages(ticket?.id ?? ""),
    queryFn: () => listMessages(ticket!.id),
    enabled: Boolean(ticket?.id),
  });

  // Mientras el detalle está abierto, el socket entra en la sala del ticket: una
  // respuesta del otro lado aparece sin que nadie recargue (spec §12).
  useWatchTicket(ticket?.id);

  const [preferredTab, setComposerTab] = useState<"public" | "internal">("public");
  // Quien no puede escribir notas internas se queda en «Pública», sin necesidad
  // de un efecto que corrija el estado después de pintar.
  const composerTab = ticket?.permissions.writeInternalNote ? preferredTab : "public";
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  // La prioridad elegida en el desplegable, a la espera del motivo.
  const [nextPriority, setNextPriority] = useState<Priority | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [workOrderOpen, setWorkOrderOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // La sugerencia va ligada al borrador que la pidió: si el texto cambia, desaparece sola al pintar.
  const [ghostFor, setGhostFor] = useState<{ draft: string; text: string } | null>(null);

  const { data: ai } = useQuery({ queryKey: aiKeys.status, queryFn: getAiStatus, staleTime: 60_000 });
  // El área del solicitante no viaja con el ticket: se busca en el catálogo de
  // áreas, que suele estar ya en caché.
  const { data: areas = [] } = useQuery({ queryKey: areaKeys.all, queryFn: listAreas });
  const requesterArea = areas.find((area) => area.id === ticket?.requester.areaId);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ticketKeys.detail(number) }),
      queryClient.invalidateQueries({ queryKey: ticketKeys.messages(ticket?.id ?? "") }),
      queryClient.invalidateQueries({ queryKey: ticketKeys.lists() }),
    ]);
  }

  const send = useMutation({
    mutationFn: () =>
      createMessage(ticket!.id, {
        type: composerTab,
        body: draft.trim(),
        attachmentIds: files.map((file) => file.id),
      }),
    onSuccess: async () => {
      setDraft("");
      setGhostFor(null);
      setFiles([]);
      setActionError(null);
      await refresh();
    },
    onError: (error) => setActionError(error.message),
  });

  /*
   * Resolver exige nota pública: si la respuesta sirve (pública, 3 letras o más) es la nota;
   * si no, se envía y se abre el modal para escribirla.
   */
  const sendAs = useMutation({
    mutationFn: async (status: TicketStatus): Promise<"done" | "needs-note"> => {
      const body = draft.trim();

      if (status === "resolved" && composerTab === "public" && body.length >= 3) {
        await updateTicket(ticket!.id, {
          status,
          note: body,
          attachmentIds: files.length ? files.map((file) => file.id) : undefined,
        });

        return "done";
      }

      await createMessage(ticket!.id, {
        type: composerTab,
        body,
        attachmentIds: files.map((file) => file.id),
      });

      if (status === "resolved") return "needs-note";
      await updateTicket(ticket!.id, { status });

      return "done";
    },
    onSuccess: async (result) => {
      setDraft("");
      setGhostFor(null);
      setFiles([]);
      setActionError(null);
      await refresh();

      if (result === "needs-note") setResolveOpen(true);
    },
    onError: async (error) => {
      setActionError(error.message);
      // El mensaje pudo salir aunque fallara el cambio de estado.
      await refresh();
    },
  });

  const patch = useMutation({
    mutationFn: (input: Parameters<typeof updateTicket>[1]) => updateTicket(ticket!.id, input),
    onSuccess: async () => {
      setActionError(null);
      await refresh();
    },
    onError: (error) => setActionError(error.message),
  });

  // Cambiar el estado desde el desplegable es un clic: durante unos segundos se puede deshacer.
  const [statusUndo, setStatusUndo] = useState<{ from: TicketStatus; to: TicketStatus } | null>(null);

  useEffect(() => {
    if (!statusUndo) return;
    const timer = window.setTimeout(() => setStatusUndo(null), 8000);

    return () => window.clearTimeout(timer);
  }, [statusUndo]);

  const take = useMutation({
    mutationFn: () => takeTicket(ticket!.id),
    onSuccess: refresh,
    onError: (error) => setActionError(error.message),
  });

  const join = useMutation({
    mutationFn: () => requestJoin(ticket!.id, {}),
    onSuccess: async () => {
      setActionError(null);
      await refresh();
    },
    onError: (error) => setActionError(error.message),
  });

  const unmerge = useMutation({
    mutationFn: (duplicateId: string) => unmergeTicket(ticket!.id, { duplicateId }),
    onSuccess: refresh,
    onError: (error) => setActionError(error.message),
  });

  // Plan A2: el equipo afectado. Lo que cambia aquí también cambia su ficha.
  const linkAsset = useMutation({
    mutationFn: (assetId: string | null) => linkTicketAsset(ticket!.id, { assetId }),
    onSuccess: async () => {
      setActionError(null);
      await refresh();
    },
    onError: (error) => setActionError(error.message),
  });

  const dismiss = useMutation({
    mutationFn: () => dismissIncident(ticket!.id),
    onSuccess: refresh,
    onError: (error) => setActionError(error.message),
  });

  const classify = useMutation({
    mutationFn: () => classifyTicket(ticket!.id),
    onSuccess: async (result) => {
      // Sin IA o sin respuesta del modelo no hay nada que refrescar, pero sí que
      // decir: el botón no puede quedarse en silencio como si hubiera funcionado.
      setActionError(result ? null : "La IA no devolvió una clasificación. Inténtalo de nuevo.");
      await refresh();
    },
    onError: (error) => setActionError(error.message),
  });

  const findIncident = useMutation({
    mutationFn: () => detectIncident(ticket!.id),
    onSuccess: async (result) => {
      setActionError(result ? null : "No se encontraron tickets del mismo incidente.");
      await refresh();
    },
    onError: (error) => setActionError(error.message),
  });

  const upload = useMutation({
    mutationFn: uploadAttachment,
    onSuccess: (attachment) => {
      setFileError(null);
      setFiles((current) => [...current, attachment]);
    },
    onError: (error) => setFileError(error.message),
  });

  /* IA-4 solo a petición («Sugerir» o Ctrl+Espacio): preguntar en cada pausa gastaba la cuota (spec §6.3). */
  const aiCompletes = Boolean(ai?.configured && ai.enabled.autocomplete);
  const ticketId = ticket?.id;
  const canGhost = Boolean(ticket?.permissions.viewInternalNotes);
  const ghost = ghostFor?.draft === draft ? ghostFor.text : "";
  const [ghosting, setGhosting] = useState(false);

  function askForCompletion() {
    if (!ticketId) return;
    setGhosting(true);
    const asked = draft;
    void autocomplete({ ticketId, draft: asked, type: composerTab })
      .then((completion) => {
        if (completion) setGhostFor({ draft: asked, text: completion });
      })
      .catch(() => undefined)
      .finally(() => setGhosting(false));
  }

  if (ticketQuery.isLoading) {
    return (
      <Plate className="flex items-center justify-center py-16">
        <span
          className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent"
          aria-label="Cargando ticket"
        />
      </Plate>
    );
  }

  if (!ticket) {
    return (
      <Plate className="flex flex-col items-center gap-3 py-16 text-center">
        <p className="text-sm text-[var(--content-ink-dim)]">No encontramos el ticket {number}.</p>
        <ActionLink to="/tickets">Volver a tickets</ActionLink>
      </Plate>
    );
  }

  const permissions = ticket.permissions;
  const isAgentView = permissions.viewInternalNotes;
  const canResolve = permissions.changeStatus && (SEND_AS_FROM[ticket.status] ?? []).includes("resolved");

  // La cabecera se queda en asignar, estado y resolver; lo ocasional va en "Más".
  const moreActions: DropdownItem[] = [
    ...(permissions.transfer
      ? [{ label: "Transferir a otra área…", icon: <ArrowRightIcon className="h-4 w-4" />, onSelect: () => setTransferOpen(true) }]
      : []),
    ...(isAgentView && ai?.configured && ai.enabled.classify
      ? [
          {
            label: classify.isPending ? "Clasificando…" : "Clasificar con IA",
            icon: <SparkleIcon className="h-4 w-4" />,
            disabled: classify.isPending,
            onSelect: () => classify.mutate(),
          },
        ]
      : []),
    ...(permissions.merge
      ? [{ label: "Fusionar duplicados…", icon: <MergeIcon className="h-4 w-4" />, onSelect: () => setMergeOpen(true) }]
      : []),
    ...(isAgentView && ai?.configured && ai.enabled.detectIncidents
      ? [
          {
            label: findIncident.isPending ? "Buscando incidente…" : "Buscar incidente",
            icon: <AlertIcon className="h-4 w-4" />,
            disabled: findIncident.isPending,
            onSelect: () => findIncident.mutate(),
          },
        ]
      : []),
  ];

  // El reloj del SLA paró: ni cuenta atrás ni colores de alerta (spec §5.3).
  const settled = isSettledStatus(ticket.status);
  const canWrite = permissions.replyPublicly || permissions.writeInternalNote;
  const messages = messagesQuery.data?.items ?? [];

  function addFiles(list: FileList | null) {
    setFileError(null);
    let room = MAX_ATTACHMENTS_PER_MESSAGE - files.length;

    for (const file of Array.from(list ?? [])) {
      if (room <= 0) {
        setFileError(`Máximo ${MAX_ATTACHMENTS_PER_MESSAGE} archivos`);
        break;
      }

      if (file.size > MAX_ATTACHMENT_BYTES) {
        setFileError(`«${file.name}» supera los 10 MB`);
        continue;
      }

      room -= 1;
      upload.mutate(file);
    }
  }

  const detailRows = (
    <>
      <DetailRow label="Solicitante" value={ticket.requester.name} />
      {requesterArea && (
        <DetailRow label="Área del solicitante" value={<AreaTag area={requesterArea} />} />
      )}
      {ticket.createdBy.id !== ticket.requester.id && (
        <DetailRow label="Registrado por" value={ticket.createdBy.name} />
      )}
      {ticket.additionalRequesters.length > 0 && (
        <DetailRow
          label="También lo reportaron"
          value={ticket.additionalRequesters.map((person) => person.name).join(", ")}
        />
      )}
      <DetailRow label="Área" value={<AreaTag area={ticket.area} />} />
      <DetailRow label="Categoría" value={ticket.categoryName ?? "Sin categoría"} />
      <DetailRow
        label="Responsables"
        value={
          ticket.assignees.length ? (
            <AvatarStack users={ticket.assignees} max={5} />
          ) : (
            <span className="text-[var(--content-ink-dim)]">Sin asignar</span>
          )
        }
      />
      <DetailRow label="Creado" value={formatWhen(ticket.createdAt)} />
      {ticket.sla.firstResponseAt && (
        <DetailRow label="1.ª respuesta" value={formatWhen(ticket.sla.firstResponseAt)} />
      )}
      <DetailRow
        label="SLA respuesta"
        value={<SlaTag state={ticket.responseState} status={ticket.status} />}
      />
      <DetailRow
        label="SLA resolución"
        value={<SlaTag state={ticket.resolutionState} status={ticket.status} />}
      />
      {/* "Vence" solo tiene sentido mientras falte por vencer. */}
      <DetailRow
        label={settled ? "Cerrado" : "Vence"}
        value={formatDateTime(
          settled ? (ticket.sla.settledAt ?? ticket.resolutionDueAt) : ticket.resolutionDueAt,
        )}
      />
    </>
  );

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        {/* Una sola tarjeta: cabecera, datos (sin columna lateral), resumen y conversación,
            separados por líneas. Antes eran tarjetas sueltas que se leían como cosas aparte. */}
        <Plate className="divide-y divide-[var(--content-border)]">
        <div className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-display text-xs tabular text-[var(--content-ink-dim)]">
                {formatTicketNumber(ticket.number)}
              </p>
              <h1 className="font-display text-xl font-semibold text-[var(--content-ink)]">
                {ticket.title}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <StatusBadge status={ticket.status} />
                {/* La IA lo intentó y no pudo; se reintenta sola en segundo
                    plano, pero el equipo merece saber por qué falta la ficha. */}
                {ticket.ai?.classificationStatus === "failed" && (
                  <span
                    title="La IA lo intentó y no pudo; vuelve a pulsar «Clasificar con IA»"
                    className="rounded-md border border-[var(--content-border)] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--content-ink-dim)]"
                  >
                    Sin clasificar
                  </span>
                )}
                {/* Quien puede cambiarla (supervisor del área o administrador) la elige aquí;
                    el cambio pide un motivo y recalcula el SLA. El resto solo la ve. */}
                {permissions.changePriority ? (
                  <select
                    aria-label="Prioridad del ticket"
                    title="Cambiar la prioridad: se pide un motivo y el plazo se recalcula"
                    value={ticket.priority}
                    onChange={(event) => {
                      const next = oneOf(PRIORITIES, event.target.value);

                      if (next && next !== ticket.priority) setNextPriority(next);
                    }}
                    className="rounded-lg border border-[var(--field-border)] bg-[var(--content-surface)] px-2 py-1 text-xs font-medium text-[var(--content-ink)]"
                  >
                    {PRIORITIES.map((value) => (
                      <option key={value} value={value}>
                        Prioridad: {PRIORITY_LABEL[value]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <PriorityBadge priority={ticket.priority} />
                )}
                {/* Lo que hizo la IA queda a la vista del equipo: el área la eligió ella y con
                    qué seguridad. Solo si la persona la mantuvo; si la cambió, ya no es su elección. */}
                {isAgentView &&
                  ticket.ai?.suggestedAreaId === ticket.area.id &&
                  ticket.ai.areaConfidence !== undefined && (
                    <span
                      title="El área de este ticket la propuso la IA al crearlo"
                      className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent-ink"
                    >
                      <SparkleIcon className="h-3 w-3" aria-hidden="true" />
                      Área por IA · {Math.round(ticket.ai.areaConfidence * 100)}%
                    </span>
                  )}
                {/* El margen del SLA en ficha ("-4h"); el detalle de cada plazo se abre al pasar por encima. */}
                <SlaTimeline sla={ticket.sla} status={ticket.status} />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {permissions.selfAssign && ticket.assignees.length === 0 && (
                <button
                  onClick={() => take.mutate()}
                  disabled={take.isPending}
                  className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)] disabled:opacity-50"
                >
                  Tomar
                </button>
              )}
              {/* Quien puede asignar no pide permiso: se añade y ya. */}
              {permissions.requestJoin && !permissions.manageAssignees && (
                <button
                  onClick={() => join.mutate()}
                  disabled={join.isPending}
                  title="Pide al supervisor que te sume a este ticket"
                  className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)] disabled:opacity-50"
                >
                  {join.isSuccess ? "Solicitud enviada" : "Unirme"}
                </button>
              )}
              {permissions.manageAssignees && (
                <button
                  onClick={() => setAssignOpen(true)}
                  className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
                >
                  Asignar
                </button>
              )}
              {/* Lo que se usa de vez en cuando va en "Más": la cabecera se queda en
                  las decisiones de cada día y el botón de resolver no compite. */}
              {moreActions.length > 0 && <DropdownMenu label="Más acciones" text="Más" items={moreActions} />}
              {permissions.changeStatus && (
                <select
                  aria-label="Estado del ticket"
                  value={ticket.status}
                  onChange={(event) => {
                    const next = oneOf(TICKET_STATUSES, event.target.value);

                    if (!next) return;

                    if (next === "resolved") {
                      setResolveOpen(true);

                      return;
                    }

                    const previous = ticket.status;

                    patch.mutate({ status: next }, { onSuccess: () => setStatusUndo({ from: previous, to: next }) });
                  }}
                  className="rounded-lg border border-[var(--field-border)] bg-[var(--content-surface)] px-2.5 py-1.5 text-xs text-[var(--content-ink)]"
                >
                  {STATUS_OPTIONS.map((status) => (
                    <option key={status} value={status}>
                      {TICKET_STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
              )}
              {/* Resolver es el cierre del trabajo: botón propio en vez de una opción
                  más del desplegable. Abre el modal que pide la nota para el solicitante. */}
              {canResolve && (
                <button
                  onClick={() => setResolveOpen(true)}
                  className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-dim"
                >
                  <CheckIcon className="h-3.5 w-3.5" /> Resolver
                </button>
              )}
            </div>
          </div>

          {statusUndo && (
            <p role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)]">
              Estado cambiado a «{TICKET_STATUS_LABEL[statusUndo.to]}».
              <ActionButton
                onClick={() => {
                  patch.mutate({ status: statusUndo.from });
                  setStatusUndo(null);
                }}
              >
                Deshacer
              </ActionButton>
            </p>
          )}
          {actionError && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red"
            >
              {actionError}
            </p>
          )}
            {isAgentView && ai?.configured && ai.enabled.summary && (
          <SummaryPanel ticketId={ticket.id} />
        )}
        </div>

        {/* Sin columna lateral, los datos irían tras toda la conversación: suben aquí, plegados, con lo que más se consulta a la vista. */}
        {!wide && (
            <details className="group text-sm">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 [&::-webkit-details-marker]:hidden">
                <span className="font-medium text-[var(--content-ink)]">Detalles</span>
                <span className="flex min-w-0 items-center gap-2">
                  <SlaTag state={ticket.resolutionState} status={ticket.status} />
                  {ticket.assignees.length ? (
                    <AvatarStack users={ticket.assignees} />
                  ) : (
                    <span className="text-xs text-[var(--content-ink-dim)]">Sin asignar</span>
                  )}
                  <ChevronDownIcon className="h-4 w-4 shrink-0 text-[var(--content-ink-dim)] transition-transform group-open:rotate-180" />
                </span>
              </summary>
              <div className="space-y-3 border-t border-[var(--content-border)] px-5 pb-4 pt-3">{detailRows}</div>
            </details>
        )}

      

        <div className="p-5">
          {messagesQuery.isLoading ? (
            <p className="text-sm text-[var(--content-ink-dim)]">Cargando la conversación…</p>
          ) : (
            <ol className="flex flex-col gap-4">
              {messages.map((message) => (
                <MessageBubble key={message.id} message={message} meId={me?.id} />
              ))}
            </ol>
          )}

          {ticket.status === "resolved" && (
            <ResolvedPanel
              ticket={ticket}
              onClose={() => patch.mutate({ status: "closed" })}
              onReopen={() => patch.mutate({ status: "reopened" })}
            />
          )}

          {ticket.permissions.answerCsat && <CsatPanel ticket={ticket} onAnswered={refresh} />}

          {canWrite && (
            <div className="mt-4 border-t border-[var(--content-border)] pt-4">
              {permissions.writeInternalNote && (
                <div className="mb-2 flex w-fit rounded-lg border border-[var(--content-border)] p-0.5">
                  <button
                    onClick={() => setComposerTab("public")}
                    aria-pressed={composerTab === "public"}
                    className={`rounded-md px-3 py-1 text-xs font-medium ${
                      composerTab === "public"
                        ? "bg-accent text-white"
                        : "text-[var(--content-ink-dim)]"
                    }`}
                  >
                    Pública
                  </button>
                  <button
                    onClick={() => setComposerTab("internal")}
                    aria-pressed={composerTab === "internal"}
                    className={`flex items-center gap-1 rounded-md px-3 py-1 text-xs font-medium ${
                      composerTab === "internal"
                        ? "bg-amber text-[#3d2905]"
                        : "text-[var(--content-ink-dim)]"
                    }`}
                  >
                    <LockIcon className="h-3 w-3" /> Interna
                  </button>
                </div>
              )}

              <div
                className={`rounded-xl border p-3 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25 ${
                  composerTab === "internal"
                    ? "border-amber/70 bg-amber/10"
                    : "border-[var(--field-border)] bg-[var(--content-bg)]"
                }`}
              >
                <div className="relative">
                  <textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Tab" && ghost) {
                        event.preventDefault();
                        setDraft((current) => current + ghost);
                        setGhostFor(null);
                      } else if (event.key === "Escape") {
                        setGhostFor(null);
                      } else if (event.key === " " && event.ctrlKey && aiCompletes && canGhost) {
                        event.preventDefault();
                        askForCompletion();
                      }
                    }}
                    rows={3}
                    maxLength={5000}
                    aria-label={composerTab === "internal" ? "Nota interna" : "Respuesta"}
                    placeholder={
                      composerTab === "internal"
                        ? "Nota interna para el equipo…"
                        : "Escribe tu respuesta…"
                    }
                    className="w-full resize-none bg-transparent text-sm text-[var(--content-ink)] outline-none"
                  />
                  {/* El fantasma se pinta debajo, alineado con lo ya escrito. */}
                  {ghost && (
                    <p
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 top-0 whitespace-pre-wrap text-sm"
                    >
                      <span className="invisible">{draft}</span>
                      <span className="italic text-[var(--content-ink-dim)]">{ghost}</span>
                    </p>
                  )}
                </div>
                {ghost && (
                  <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
                    Tab para aceptar · Esc para descartar
                  </p>
                )}

                {/* La IA solo continúa la frase si se le pide: ni un token por
                    el mero hecho de estar escribiendo. */}
                {aiCompletes && canGhost && (
                  <ActionButton onClick={askForCompletion} disabled={ghosting} title="Ctrl + Espacio" className="mt-1">
                    <SparkleIcon className={`h-3 w-3 ${ghosting ? "animate-pulse" : ""}`} />
                    {ghosting ? "Pensando…" : "Sugerir continuación"}
                  </ActionButton>
                )}

                {files.length > 0 && (
                  <ul className="mb-2 flex flex-wrap gap-1.5">
                    {files.map((file) => (
                      <li
                        key={file.id}
                        className="flex items-center gap-1.5 rounded-md bg-[var(--content-surface)] px-2 py-1 text-xs text-[var(--content-ink)]"
                      >
                        {file.fileName}
                        <button
                          onClick={() =>
                            setFiles((current) => current.filter((item) => item.id !== file.id))
                          }
                          className="text-[var(--content-ink-dim)] hover:text-red"
                          aria-label={`Quitar ${file.fileName}`}
                        >
                          <XIcon className="h-3 w-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {fileError && <p className="mb-2 text-xs text-red">{fileError}</p>}

                <div className="mt-2 flex items-center justify-between">
                  {/* `sr-only` y no `hidden`: con display:none el campo sale del
                      orden de tabulación y adjuntar deja de ser posible con teclado. */}
                  <label
                    className="cursor-pointer rounded text-[var(--content-ink-dim)] hover:text-[var(--content-ink)] focus-within:ring-2 focus-within:ring-accent"
                    title="Adjuntar archivo"
                  >
                    <PaperclipIcon />
                    <input
                      type="file"
                      multiple
                      aria-label="Adjuntar archivo"
                      accept={ALLOWED_ATTACHMENT_MIME.join(",")}
                      className="sr-only"
                      onChange={(event) => {
                        addFiles(event.target.files);
                        event.target.value = "";
                      }}
                    />
                  </label>
                  <SendButton
                    disabled={draft.trim().length === 0 || send.isPending || sendAs.isPending}
                    pending={send.isPending || sendAs.isPending}
                    targets={permissions.changeStatus ? sendAsTargets(ticket.status) : []}
                    onSend={() => send.mutate()}
                    onSendAs={(status) => sendAs.mutate(status)}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
        </Plate>
      </div>

      <div className="space-y-4">
        {wide && <Plate className="space-y-3 p-4 text-sm">{detailRows}</Plate>}

        <AssetCard
          ticket={ticket}
          busy={linkAsset.isPending}
          onLink={() => setAssetPickerOpen(true)}
          onUnlink={() => linkAsset.mutate(null)}
          onConvert={() => setWorkOrderOpen(true)}
          onResolve={() => setResolveOpen(true)}
        />

        {isAgentView && ticket.ai?.incident?.status === "detected" && (
          <Plate className="border-amber/40 bg-amber/10 p-4 text-sm">
            <p className="flex items-center gap-1.5 font-medium text-amber">
              <AlertIcon /> Parte de un incidente
            </p>
            <p className="mt-1 text-[var(--content-ink-dim)]">{ticket.ai.incident.label}</p>
            <p className="mt-0.5 text-xs text-[var(--content-ink-dim)]">
              Detectado con {Math.round(ticket.ai.incident.confidence * 100)}% de confianza. La IA
              no fusiona nada por su cuenta.
            </p>
            {permissions.manageAssignees && (
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                {permissions.merge && (
                  <ActionButton onClick={() => setMergeOpen(true)}>Ver tickets del incidente</ActionButton>
                )}
                <button
                  onClick={() => dismiss.mutate()}
                  disabled={dismiss.isPending}
                  className="text-[var(--content-ink-dim)] hover:underline disabled:opacity-50"
                >
                  No es un incidente
                </button>
              </div>
            )}
          </Plate>
        )}

        {(ticket.mergedInto || ticket.mergedTickets.length > 0) && (
          <Plate className="p-4 text-sm">
            <h2 className="mb-2 font-display text-sm font-semibold text-[var(--content-ink)]">Duplicados</h2>

            {/* Este ticket es el absorbido: lo único que hace falta es el camino
                de vuelta al principal, donde sigue la conversación. */}
            {ticket.mergedInto && (
              <div className="rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] p-2.5 text-xs">
                <p className="text-[var(--content-ink-dim)]">
                  Fusionado dentro de{" "}
                  <Link
                    to={`/tickets/${formatTicketNumber(ticket.mergedInto.number)}`}
                    className="font-display tabular text-accent-ink hover:underline"
                  >
                    {formatTicketNumber(ticket.mergedInto.number)}
                  </Link>
                  {ticket.mergedInto.mergedAt && ` · ${formatWhen(ticket.mergedInto.mergedAt)}`}
                </p>
                <p className="mt-0.5 text-[var(--content-ink)]">{ticket.mergedInto.title}</p>
                <p className="mt-1 text-[var(--content-ink-dim)]">
                  Este ticket quedó cerrado; su atención continúa allí.
                </p>
              </div>
            )}

            {/* De cada duplicado se muestra la ficha, no solo el número, para no abrir otra pestaña (spec §7.5.1). */}
            <ul className="space-y-2">
              {ticket.mergedTickets.map((merged) => (
                <li
                  key={merged.id}
                  className="rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] p-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      to={`/tickets/${formatTicketNumber(merged.number)}`}
                      className="min-w-0 text-xs hover:underline"
                    >
                      <span className="font-display tabular text-[var(--content-ink-dim)]">
                        {formatTicketNumber(merged.number)}
                      </span>{" "}
                      <span className="text-[var(--content-ink)]">{merged.title}</span>
                    </Link>
                    {permissions.unmerge && (
                      <ActionButton onClick={() => unmerge.mutate(merged.id)} disabled={unmerge.isPending}>
                        Separar
                      </ActionButton>
                    )}
                  </div>
                  {merged.description && (
                    <p className="mt-1 line-clamp-3 text-xs text-[var(--content-ink-dim)]">
                      {merged.description}
                    </p>
                  )}
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-[var(--content-ink-dim)]">
                    {merged.requesterName && <span>{merged.requesterName}</span>}
                    {merged.createdAt && <span>· creado {formatWhen(merged.createdAt)}</span>}
                    {merged.mergedAt && <span>· fusionado {formatWhen(merged.mergedAt)}</span>}
                  </p>
                </li>
              ))}
            </ul>
          </Plate>
        )}

        <Plate className="p-4 text-sm">
          <h2 className="mb-2 font-display text-sm font-semibold text-[var(--content-ink)]">Historial</h2>
          <ul className="space-y-2 text-xs text-[var(--content-ink-dim)]">
            {ticket.history.map((entry, index) => (
              <li key={`${entry.status}-${index}`}>
                {TICKET_STATUS_LABEL[entry.status]}
                {entry.by ? ` · ${entry.by.name}` : ""} — {formatWhen(entry.at)}
              </li>
            ))}
          </ul>
        </Plate>
      </div>

      <AssignModal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        ticket={ticket}
        onSaved={refresh}
      />

      <ResolveModal
        open={resolveOpen}
        onClose={() => setResolveOpen(false)}
        onConfirm={(note) => {
          setResolveOpen(false);
          patch.mutate({ status: "resolved", note });
        }}
      />

      <TransferModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        ticket={ticket}
        onDone={refresh}
      />

      <PriorityModal
        key={nextPriority ?? "cerrado"}
        ticket={ticket}
        priority={nextPriority}
        onClose={() => setNextPriority(null)}
        onDone={refresh}
      />

      <MergeModal
        open={mergeOpen}
        onClose={() => setMergeOpen(false)}
        ticket={ticket}
        onDone={refresh}
      />

      <AssetPicker
        open={assetPickerOpen}
        onClose={() => setAssetPickerOpen(false)}
        ticketId={ticket.id}
        onPick={(asset) => linkAsset.mutate(asset.id)}
        {...(ticket.asset ? { selectedId: ticket.asset.id } : {})}
      />

      <WorkOrderModal
        open={workOrderOpen}
        onClose={() => setWorkOrderOpen(false)}
        ticket={ticket}
        onDone={async () => {
          await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: assetKeys.all })]);
        }}
      />
    </div>
  );
}


/**
 * IA-3 solo a petición, para cuidar la cuota gratuita (spec §6.3). El resumen se reutiliza
 * hasta que la conversación avanza tres mensajes; «Regenerar» fuerza uno nuevo.
 */
function SummaryPanel({ ticketId }: { ticketId: string }) {
  const queryClient = useQueryClient();
  const [requested, setRequested] = useState(false);
  const [open, setOpen] = useState(true);

  const { data, isFetching } = useQuery({
    queryKey: aiKeys.summary(ticketId),
    queryFn: () => getSummary(ticketId),
    enabled: requested,
  });

  const regenerate = useMutation({
    mutationFn: () => regenerateSummary(ticketId),
    onSuccess: (result) => queryClient.setQueryData(aiKeys.summary(ticketId), result),
  });

  // Antes de pedirlo, el panel es solo el botón: ocupa una línea y no promete
  // un resumen que todavía no existe.
  if (!requested) {
    return (
      <div className="mt-4">
        <ActionButton onClick={() => setRequested(true)}>
          <SummaryIcon className="h-3.5 w-3.5" /> Ver resumen del ticket
        </ActionButton>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => setOpen((value) => !value)}
          className="flex flex-1 items-center justify-between text-left"
        >
          <span className="flex items-center gap-1.5 font-display text-xs font-semibold uppercase tracking-wide text-accent-ink">
            <SparkleIcon /> Resumen de IA
          </span>
        </button>
        <div className="flex items-center gap-2">
          <button
            onClick={() => regenerate.mutate()}
            disabled={regenerate.isPending || isFetching}
            className="text-xs text-[var(--content-ink-dim)] hover:text-[var(--content-ink)] disabled:opacity-50"
          >
            {regenerate.isPending ? "Generando…" : "Regenerar"}
          </button>
          <button
            onClick={() => setOpen((value) => !value)}
            aria-label={open ? "Ocultar resumen" : "Mostrar resumen"}
          >
            <ChevronDownIcon
              className={`text-[var(--content-ink-dim)] transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        </div>
      </div>

      {open && (
        <p className="mt-2 text-sm leading-relaxed text-[var(--content-ink-dim)]">
          {isFetching
            ? "Preparando el resumen…"
            : (data?.summary ?? "La IA no devolvió resumen. Pulsa «Regenerar» para reintentarlo.")}
        </p>
      )}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[var(--content-ink-dim)]">{label}</span>
      <span className="text-right text-[var(--content-ink)]">{value}</span>
    </div>
  );
}

function MessageBubble({ message, meId }: { message: MessageView; meId?: string }) {
  if (message.type === "system") {
    const event = message.systemEvent;

    return (
      <li className="flex justify-center">
        <span className="rounded-full bg-[var(--content-bg)] px-3 py-1 text-xs text-[var(--content-ink-dim)]">
          {/* Incluye eventos de los duplicados absorbidos; sin decir de cuál vienen, parecerían de este ticket. */}
          {message.fromTicket && (
            <span className="font-display tabular">
              {formatTicketNumber(message.fromTicket.number)} ·{" "}
            </span>
          )}
          {describeEvent(event)} · {formatWhen(message.createdAt)}
        </span>
      </li>
    );
  }

  const internal = message.type === "internal";

  /*
   * Lo propio a la derecha y con color; lo ajeno a la izquierda y en gris. La nota interna va
   * en amarillo porque el solicitante no la lee, y eso pesa más que el autor.
   */
  const mine = Boolean(message.author && message.author.id === meId);
  const own = mine && !internal;

  return (
    <li className={`flex gap-3 ${mine ? "flex-row-reverse" : ""}`}>
      <Avatar name={message.author?.name} src={message.author?.avatarUrl} size="sm" />
      <div
        className={`min-w-0 max-w-[85%] rounded-xl px-3 py-2.5 text-sm ${
          internal
            ? "border border-amber/40 bg-amber/10"
            : own
              ? "bg-accent text-white"
              : "bg-[var(--content-bg)]"
        } ${message.fromTicket ? "border-l-2 border-l-[var(--content-ink-dim)]/40" : ""}`}
      >
        <div
          className={`mb-0.5 flex flex-wrap items-center gap-2 ${mine ? "justify-end" : ""}`}
        >
          <span className={`font-medium ${own ? "text-white" : "text-[var(--content-ink)]"}`}>
            {/* El nombre primero y el "(Tú)" detrás: al releer el hilo —o al
                exportarlo— un "Tú" suelto no dice quién escribió. */}
            {mine ? `${message.author!.name} (Tú)` : (message.author?.name ?? "Sistema")}
          </span>
          {internal && (
            <span className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-amber">
              <LockIcon className="h-3 w-3" /> Interna
            </span>
          )}
          {/* Sobre el ámbar de la nota interna el gris tenue no contrasta en tema oscuro. */}
          <span
            className={`text-xs ${
              own ? "text-white/70" : internal ? "text-[var(--content-ink)]" : "text-[var(--content-ink-dim)]"
            }`}
          >
            {formatWhen(message.createdAt)}
          </span>
          {/* Viene de un duplicado absorbido: se lee aquí, pero vive allí. */}
          {message.fromTicket && (
            <Link
              to={`/tickets/${formatTicketNumber(message.fromTicket.number)}`}
              className={`rounded-full border px-1.5 py-0.5 text-[10px] ${
                own
                  ? "border-white/30 text-white/80 hover:text-white"
                  : internal
                    ? "border-[var(--content-border)] text-[var(--content-ink)]"
                    : "border-[var(--content-border)] text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
              }`}
            >
              Original de {formatTicketNumber(message.fromTicket.number)}
            </Link>
          )}
        </div>
        <p className={`whitespace-pre-wrap ${own ? "text-white" : "text-[var(--content-ink)]"}`}>
          {message.body}
        </p>
        {message.attachments.length > 0 && (
          <ul className={`mt-2 flex flex-wrap gap-1.5 ${mine ? "justify-end" : ""}`}>
            {message.attachments.map((file) => (
              <li key={file.id}>
                <a
                  href={attachmentUrl(file.id)}
                  target="_blank"
                  rel="noreferrer"
                  className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${
                    own
                      ? "border-white/30 text-white hover:bg-white/10"
                      : "border-[var(--content-border)] text-[var(--content-ink)] hover:bg-[var(--content-surface)]"
                  }`}
                >
                  <PaperclipIcon className="h-3 w-3" />
                  {file.fileName}
                  <span className={own ? "text-white/70" : "text-[var(--content-ink-dim)]"}>
                    {formatBytes(file.sizeBytes)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function describeEvent(event: MessageView["systemEvent"]): string {
  if (!event) return "Actualización";

  switch (event.kind) {
    case "status_changed":
      return `Estado: ${label(event.from)} → ${label(event.to)}${event.reason ? ` · ${event.reason}` : ""}`;
    case "priority_changed":
      return `Prioridad: ${priorityLabel(event.from)} → ${priorityLabel(event.to)}${event.reason ? ` · ${event.reason}` : ""}`;
    case "category_changed":
      return `Categoría: ${event.to}`;
    case "assignees_changed":
      return `Responsables: ${event.to}`;
    case "transferred":
      return `Transferido de ${event.from} a ${event.to}${event.reason ? ` · ${event.reason}` : ""}`;
    case "merged":
      return `Absorbió el duplicado ${event.to}${event.reason ? ` · ${event.reason}` : ""}`;
    case "merged_into":
      return `Este ticket se fusionó con ${event.to} y quedó cerrado${event.reason ? ` · ${event.reason}` : ""}`;
    case "unmerged":
      return `Fusión deshecha: ${event.to}`;
    case "join_requested":
      return `${event.to} pidió unirse${event.reason ? ` · ${event.reason}` : ""}`;
    case "csat_answered":
      return `El solicitante calificó la atención con ${event.to}${event.reason ? ` · "${event.reason}"` : ""}`;
    case "asset_linked":
      return event.from ? `Equipo cambiado: ${event.from} → ${event.to}` : `Equipo vinculado: ${event.to}`;
    case "asset_unlinked":
      return `Equipo desvinculado${event.from ? `: ${event.from}` : ""}`;
    case "work_order_created":
      return `Se abrió la orden de trabajo ${event.to} para el equipo`;
    case "work_order_completed":
      return `La orden de trabajo ${event.to} se completó`;
    case "work_order_cancelled":
      return `La orden de trabajo ${event.to} se canceló${event.reason ? ` · ${event.reason}` : ""}`;
    default:
      return "Actualización";
  }
}

function label(status?: string): string {
  const known = oneOf(TICKET_STATUSES, status);

  return known ? TICKET_STATUS_LABEL[known] : (status ?? "");
}

// Equipo afectado (plan A2)

/**
 * Las averías del equipo solo las ve el área que lo mantiene. Sin equipo,
 * a quien puede vincularlo se le ofrece un enlace.
 */
function AssetCard({
  ticket,
  busy,
  onLink,
  onUnlink,
  onConvert,
  onResolve,
}: {
  ticket: TicketDetail;
  busy: boolean;
  onLink: () => void;
  onUnlink: () => void;
  onConvert: () => void;
  onResolve: () => void;
}) {
  const { asset, workOrders = [], permissions } = ticket;

  if (!asset) {
    if (!permissions.linkAsset) return null;

    return (
      <Plate className="p-4">
        <ActionButton onClick={onLink} disabled={busy}>
          <WrenchIcon className="h-3.5 w-3.5" /> Vincular un equipo
        </ActionButton>
      </Plate>
    );
  }

  const openOrder = workOrders.some((order) => order.status !== "completed" && order.status !== "cancelled");
  // La OT terminó y el ticket sigue abierto: se sugiere resolverlo, pero no se
  // resuelve solo, porque resolver exige una nota para el solicitante (plan A2).
  const finished = !openOrder ? workOrders.filter((order) => order.status === "completed").at(-1) : undefined;
  const suggestResolve = Boolean(finished) && permissions.changeStatus && !isSettledStatus(ticket.status);

  // El área del ticket no es la que mantiene el equipo: la OT no la puede abrir
  // ella. Se dice qué hacer en vez de esconder el botón sin explicación.
  const otherArea =
    permissions.viewInternalNotes &&
    !permissions.createWorkOrder &&
    !openOrder &&
    asset.status !== "retired" &&
    asset.area.id !== ticket.area.id;

  return (
    <Plate role="region" aria-labelledby="equipo-afectado" className="space-y-3 p-4 text-sm">
      <h2 id="equipo-afectado" className="font-display text-sm font-semibold text-[var(--content-ink)]">
        Equipo afectado
      </h2>

      {/* Entera es el enlace al equipo, si quien mira lo puede abrir. */}
      <RecordCard to={asset.canOpen ? `/activos/${formatAssetNumber(asset.number)}` : undefined}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-display text-xs tabular text-[var(--content-ink-dim)]">
              {formatAssetNumber(asset.number)}
            </p>
            <p className="font-medium text-[var(--content-ink)]">{asset.name}</p>
          </div>
          <AssetStatusBadge status={asset.status} />
        </div>
        <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
          {ASSET_TYPE_LABEL[asset.type]} · {asset.location}
        </p>
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-[var(--content-ink-dim)]">
          Lo mantiene <AreaTag area={asset.area} />
        </p>
      </RecordCard>

      {asset.recentFailures && (
        <div>
          <p className="mb-1 text-xs font-medium text-[var(--content-ink-dim)]">Últimas averías</p>
          {asset.recentFailures.length === 0 ? (
            <p className="text-xs text-[var(--content-ink-dim)]">Sin averías registradas.</p>
          ) : (
            <ul className="space-y-1 text-xs">
              {asset.recentFailures.map((failure) => (
                <li key={`${failure.at}-${failure.workOrder?.id ?? ""}`} className="flex justify-between gap-2">
                  <span className="min-w-0 truncate text-[var(--content-ink)]" title={failure.title}>
                    {failure.title}
                  </span>
                  <span className="shrink-0 text-[var(--content-ink-dim)]">
                    {failure.workOrder && (
                      <span className="font-display tabular">{formatWorkOrderNumber(failure.workOrder.number)} · </span>
                    )}
                    {formatWhen(failure.at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {workOrders.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium text-[var(--content-ink-dim)]">Órdenes de trabajo</p>
          {/* Una tarjeta por orden, como la del equipo: la API solo manda las que
              quien mira puede abrir, así que todas son enlace. */}
          <ul className="space-y-2">
            {workOrders.map((order) => (
              <li key={order.id}>
                <RecordCard to={`/ordenes/${formatWorkOrderNumber(order.number)}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-display text-xs tabular text-[var(--content-ink-dim)]">
                        {formatWorkOrderNumber(order.number)}
                      </p>
                      <p className="font-medium text-[var(--content-ink)]">{order.title}</p>
                    </div>
                    <WorkOrderStatusBadge status={order.status} />
                  </div>
                  <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
                    {WORK_ORDER_TYPE_LABEL[order.type]} · {formatWhen(order.createdAt)}
                  </p>
                </RecordCard>
              </li>
            ))}
          </ul>
        </div>
      )}

      {suggestResolve && finished && (
        <div role="status" className="rounded-lg border border-green/40 bg-green/10 p-2.5 text-xs">
          <p className="text-[var(--content-ink)]">
            La orden {formatWorkOrderNumber(finished.number)} se completó. Si el problema quedó resuelto, resuelve el
            ticket con una nota para el solicitante.
          </p>
          {/* Un ticket sin responsable no se resuelve (lo rechaza el servidor):
              se dice qué falta en vez de ofrecer un botón que acabaría en error. */}
          {ticket.status === "open" ? (
            <p className="mt-1.5 text-[var(--content-ink-dim)]">
              Antes, tómalo o asígnalo: un ticket sin responsable no se puede resolver.
            </p>
          ) : (
            <ActionButton onClick={onResolve} className="mt-1.5">
              Resolver el ticket
            </ActionButton>
          )}
        </div>
      )}

      {otherArea && (
        <p className="text-xs text-[var(--content-ink-dim)]">
          La orden de trabajo la abre {asset.area.name}, que mantiene el equipo: transfiere el ticket si
          la avería es suya.
        </p>
      )}

      {(permissions.createWorkOrder || permissions.linkAsset) && (
        <div className="flex flex-wrap items-center gap-3">
          {permissions.createWorkOrder && (
            <button
              onClick={onConvert}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-dim"
            >
              <WrenchIcon className="h-3.5 w-3.5" /> Convertir en orden de trabajo
            </button>
          )}
          {permissions.linkAsset && (
            <>
              <ActionButton onClick={onLink} disabled={busy}>
                Cambiar equipo
              </ActionButton>
              <ActionButton onClick={onUnlink} disabled={busy}>
                Quitar
              </ActionButton>
            </>
          )}
        </div>
      )}
    </Plate>
  );
}

/** El estado del equipo no trae respuesta marcada: un "sí" por defecto inflaría la parada en los reportes. */
function WorkOrderModal({
  open,
  onClose,
  ticket,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  ticket: TicketDetail;
  onDone: () => Promise<void>;
}) {
  const [title, setTitle] = useState(ticket.title);
  const [description, setDescription] = useState(ticket.description);
  const [outOfService, setOutOfService] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Cada vez que se abre, parte del ticket tal como está ahora.
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);

    if (open) {
      setTitle(ticket.title);
      setDescription(ticket.description);
      setOutOfService(null);
      setError(null);
    }
  }

  const create = useMutation({
    mutationFn: () =>
      createWorkOrderFromTicket(ticket.id, {
        title: title.trim(),
        description: description.trim() || undefined,
        outOfService: outOfService!,
      }),
    onSuccess: async () => {
      await onDone();
      onClose();
    },
    onError: (cause) => setError(cause.message),
  });

  const asset = ticket.asset;
  const valid = title.trim().length >= 5 && outOfService !== null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Convertir en orden de trabajo"
      wide
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => create.mutate()}
            disabled={!valid || create.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {create.isPending ? "Abriendo…" : "Abrir orden correctiva"}
          </button>
        </>
      }
    >
      {asset && (
        <p className="mb-3 text-sm text-[var(--content-ink-dim)]">
          La falla queda registrada en la historia de{" "}
          <strong className="text-[var(--content-ink)]">
            {formatAssetNumber(asset.number)} · {asset.name}
          </strong>
          . El ticket conserva su SLA y su conversación: el solicitante sigue hablando aquí.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red">
          {error}
        </p>
      )}

      <label className="mb-3 block">
        <span className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">Título de la orden</span>
        <input
          value={title}
          maxLength={120}
          onChange={(event) => setTitle(event.target.value)}
          className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
        />
      </label>
      <label className="mb-4 block">
        <span className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
          Descripción técnica <span className="font-normal">(sale del ticket; ajústala si hace falta)</span>
        </span>
        <textarea
          value={description}
          rows={4}
          maxLength={5000}
          onChange={(event) => setDescription(event.target.value)}
          className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
        />
      </label>

      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-[var(--content-ink-dim)]">
          ¿El equipo queda fuera de servicio?
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            { value: true, label: "Sí, no se puede usar", hint: "Pasa a En reparación y cuenta tiempo de parada." },
            { value: false, label: "No, sigue funcionando", hint: "Se registra la falla sin parada." },
          ].map((option) => (
            <label
              key={String(option.value)}
              className={`flex cursor-pointer gap-2 rounded-lg border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-accent/25 ${
                outOfService === option.value
                  ? "border-accent bg-accent/10"
                  : "border-[var(--content-border)] hover:bg-[var(--content-bg)]"
              }`}
            >
              <input
                type="radio"
                name="out-of-service"
                checked={outOfService === option.value}
                onChange={() => setOutOfService(option.value)}
                className="mt-1"
              />
              <span>
                <span className="block font-medium text-[var(--content-ink)]">{option.label}</span>
                <span className="block text-xs text-[var(--content-ink-dim)]">{option.hint}</span>
              </span>
            </label>
          ))}
        </div>
        {asset?.status === "in_repair" && (
          <p className="mt-2 text-xs text-[var(--content-ink-dim)]">
            El equipo ya está en reparación por otra orden; su tiempo de parada ya está contando.
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

function ResolvedPanel({
  ticket,
  onClose,
  onReopen,
}: {
  ticket: TicketDetail;
  onClose: () => void;
  onReopen: () => void;
}) {
  // Solo el solicitante confirma que el problema desapareció (spec §5.2).
  const isRequesterSide = !ticket.permissions.viewInternalNotes;

  if (!isRequesterSide) return null;

  return (
    <div className="mt-4 rounded-xl border-2 border-green bg-green/10 p-4">
      <p className="flex items-center gap-1.5 text-sm font-medium text-[var(--content-ink)]">
        <CheckIcon /> El equipo marcó este ticket como resuelto.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          onClick={onClose}
          className="rounded-lg bg-green px-3 py-1.5 text-xs font-semibold text-[#06210f]"
        >
          Sí, se resolvió
        </button>
        <button
          onClick={onReopen}
          className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)]"
        >
          No, sigue el problema
        </button>
      </div>
    </div>
  );
}

/** Encuesta (spec §7.6): el servidor manda `answerCsat` ya resuelto; aquí no se decide cuándo mostrarla. */
function CsatPanel({ ticket, onAnswered }: { ticket: TicketDetail; onAnswered: () => Promise<void> }) {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: () =>
      answerCsat(ticket.id, {
        rating,
        comment: comment.trim() || undefined,
      }),
    onSuccess: onAnswered,
    onError: (cause) => setError(cause.message),
  });

  const shown = hover || rating;

  return (
    <div className="mt-4 rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4">
      <p className="text-sm font-medium text-[var(--content-ink)]">
        ¿Cómo calificarías la atención recibida?
      </p>
      <div className="mt-2 flex items-center gap-1" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((value) => (
          <button
            key={value}
            type="button"
            onMouseEnter={() => setHover(value)}
            onFocus={() => setHover(value)}
            onClick={() => setRating(value)}
            aria-label={`${value} de 5`}
            aria-pressed={rating === value}
            className={`rounded p-0.5 transition-colors ${
              value <= shown ? "text-amber" : "text-[var(--content-ink-dim)]"
            }`}
          >
            <StarIcon className="h-5 w-5" />
          </button>
        ))}
        {rating > 0 && (
          <span className="ml-2 font-display text-xs tabular text-[var(--content-ink-dim)]">
            {rating}/5
          </span>
        )}
      </div>
      <textarea
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        rows={2}
        maxLength={1000}
        aria-label="Comentario de la calificación"
        placeholder="¿Algo que quieras añadir? (opcional)"
        className="mt-3 w-full resize-none rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] placeholder:text-[var(--content-ink-dim)]"
      />
      {error && <p className="mt-2 text-xs text-red">{error}</p>}
      <button
        onClick={() => send.mutate()}
        disabled={rating === 0 || send.isPending}
        className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:bg-accent-dim disabled:opacity-50"
      >
        {send.isPending ? "Enviando…" : "Enviar calificación"}
      </button>
    </div>
  );
}

function AssignModal({
  open,
  onClose,
  ticket,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  ticket: TicketDetail;
  onSaved: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>(() =>
    ticket.assignees.map((person) => person.id),
  );

  const [search, setSearch] = useState("");
  const [order, setOrder] = useState<MemberOrder>("load");
  const [error, setError] = useState<string | null>(null);

  // Al abrirse, la selección vuelve a partir de los responsables actuales. Es el
  // patrón de React para ajustar estado cuando cambia una prop, sin efecto.
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);

    if (open) setSelected(ticket.assignees.map((person) => person.id));
  }

  const { data: members = [] } = useQuery({
    queryKey: areaKeys.workload(ticket.area.id),
    queryFn: () => listAreaWorkload(ticket.area.id),
    enabled: open,
  });

  const save = useMutation({
    mutationFn: () => setAssignees(ticket.id, { assigneeIds: selected }),
    onSuccess: async () => {
      await onSaved();
      onClose();
    },
    onError: (cause) => setError(cause.message),
  });

  const assignedNow = ticket.assignees.map((person) => person.id);

  const visible = sortMembers(
    members.filter((member) => member.name.toLowerCase().includes(search.trim().toLowerCase())),
    order,
  );

  // La barra se mide contra la persona más cargada del área, no contra un tope
  // inventado: lo que importa es el reparto relativo.
  const peak = Math.max(1, ...members.map((member) => member.load));

  const awaySelected = members.filter(
    (member) => member.availability.state === "away" && selected.includes(member.id),
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Asignar responsables"
      wide
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => save.mutate()}
            disabled={save.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            Guardar responsables
          </button>
        </>
      }
    >
      {error && <p className="mb-2 text-sm text-red">{error}</p>}

      <input
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Buscar en el área…"
        className="mb-3 w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
      />
      <div className="mb-2 flex justify-end">
        <MemberOrderToggle value={order} onChange={setOrder} />
      </div>

      <ul className="space-y-1">
        {visible.map((member) => {
          const away = member.availability.state === "away";
          const checked = selected.includes(member.id);
          // A quien está ausente no se le asigna; si ya era responsable, se le puede quitar.
          const locked = away && !assignedNow.includes(member.id);

          return (
            <li key={member.id}>
              <label
                className={`flex items-center gap-3 rounded-lg px-2 py-2 ${
                  away ? "opacity-60" : "hover:bg-[var(--content-bg)]"
                } ${locked ? "cursor-not-allowed" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={locked}
                  onChange={(event) =>
                    setSelected((current) =>
                      event.target.checked
                        ? [...current, member.id]
                        : current.filter((id) => id !== member.id),
                    )
                  }
                  className="h-4 w-4 accent-accent disabled:cursor-not-allowed"
                />
                <Avatar name={member.name} src={member.avatarUrl} available={!away} size="sm" />

                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm text-[var(--content-ink)]">
                    {member.name}
                    {member.suggested && (
                      <span
                        className="flex items-center gap-0.5 text-xs font-medium text-amber"
                        title="Disponible y con menos carga"
                      >
                        <StarIcon /> Sugerido
                      </span>
                    )}
                  </span>
                  <LoadBar load={member.load} peak={peak} away={away} />
                </span>

                {away ? (
                  <span className="flex w-44 shrink-0 justify-end">
                    <AwayTag awayUntil={member.availability.awayUntil} />
                  </span>
                ) : (
                  <span className="w-44 shrink-0 text-right text-xs text-[var(--content-ink-dim)]">
                    {member.openTickets} abiertos
                    {member.urgentOrHigh > 0 && ` · ${member.urgentOrHigh} urg./alta`}
                    {member.atRisk > 0 && (
                      <span className="text-red"> · {member.atRisk} en riesgo</span>
                    )}
                    <span className="block">{member.resolvedThisWeek} resueltos esta semana</span>
                  </span>
                )}
              </label>
            </li>
          );
        })}
        {visible.length === 0 && (
          <p className="text-sm text-[var(--content-ink-dim)]">Nadie coincide con la búsqueda.</p>
        )}
      </ul>

      {/*
        A nadie ausente se le asigna, pero quien ya era responsable antes de
        ausentarse sigue en la lista: se avisa para que el supervisor decida.
      */}
      {awaySelected.length > 0 && (
        <p className="mt-3 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-xs text-amber">
          {awaySelected.map((member) => member.name).join(", ")}{" "}
          {awaySelected.length === 1 ? "está ausente y sigue" : "están ausentes y siguen"} como
          responsable: puede que nadie atienda el ticket hasta su regreso.
        </p>
      )}
    </Modal>
  );
}

/** "urgent" → "Urgente"; lo que no sea una prioridad conocida se muestra tal cual. */
function priorityLabel(value?: string): string {
  const known = oneOf(PRIORITIES, value ?? "");

  return known ? PRIORITY_LABEL[known] : (value ?? "");
}

/**
 * Cambiar la prioridad pide un motivo (queda en el historial) y recalcula el
 * plazo del SLA con la política de la prioridad nueva. Cancelar no cambia nada.
 */
function PriorityModal({
  ticket,
  priority,
  onClose,
  onDone,
}: {
  ticket: TicketDetail;
  priority: Priority | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const change = useMutation({
    mutationFn: (next: Priority) => updateTicket(ticket.id, { priority: next, reason: reason.trim() }),
    onSuccess: async () => {
      await onDone();
      onClose();
    },
    onError: (cause) => setError(cause.message),
  });

  const valid = reason.trim().length >= 3;

  return (
    <Modal
      open={priority !== null}
      onClose={onClose}
      title="Cambiar la prioridad"
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => priority && change.mutate(priority)}
            disabled={!valid || change.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            Cambiar a {priority ? PRIORITY_LABEL[priority] : ""}
          </button>
        </>
      }
    >
      {error && <p className="mb-2 text-sm text-red">{error}</p>}

      <p className="mb-3 text-sm text-[var(--content-ink)]">
        De <strong>{PRIORITY_LABEL[ticket.priority]}</strong> a <strong>{priority ? PRIORITY_LABEL[priority] : ""}</strong>.
      </p>

      <label htmlFor="priority-reason" className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
        Motivo (obligatorio)
      </label>
      <input
        id="priority-reason"
        autoFocus
        value={reason}
        maxLength={280}
        onChange={(event) => setReason(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && valid && priority) change.mutate(priority);
        }}
        placeholder="Ej. Afecta a todo el piso"
        className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
      />

      <p className="mt-3 text-xs text-[var(--content-ink-dim)]">
        El motivo queda en el historial del ticket. El plazo del SLA se recalcula con los tiempos de la nueva prioridad.
      </p>
    </Modal>
  );
}

function TransferModal({
  open,
  onClose,
  ticket,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  ticket: TicketDetail;
  onDone: () => Promise<void>;
}) {
  const [areaId, setAreaId] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const { data: areas = [] } = useQuery({
    queryKey: areaKeys.all,
    queryFn: listAreas,
    enabled: open,
  });

  const transfer = useMutation({
    mutationFn: () => transferTicket(ticket.id, { areaId, reason: reason.trim() }),
    onSuccess: async () => {
      await onDone();
      setAreaId("");
      setReason("");
      onClose();
    },
    onError: (cause) => setError(cause.message),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Transferir a otra área"
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => transfer.mutate()}
            disabled={!areaId || reason.trim().length < 3 || transfer.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            Transferir
          </button>
        </>
      }
    >
      {error && <p className="mb-2 text-sm text-red">{error}</p>}

      <label className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
        Área destino
      </label>
      <select
        value={areaId}
        onChange={(event) => setAreaId(event.target.value)}
        className="mb-3 w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
      >
        <option value="">Selecciona un área</option>
        {areas
          .filter((area: Area) => area.id !== ticket.area.id && area.receivesTickets)
          .map((area: Area) => (
            <option key={area.id} value={area.id}>
              {area.name}
            </option>
          ))}
      </select>

      <label className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
        Motivo (obligatorio)
      </label>
      <input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="Ej. Es una consulta de nómina, no de sistemas"
        className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
      />

      <p className="mt-3 text-xs text-[var(--content-ink-dim)]">
        El ticket vuelve a <strong>Abierto</strong> en el área nueva y se queda sin responsables. El
        plazo del SLA sigue corriendo: mide lo que lleva esperando el solicitante.
      </p>
    </Modal>
  );
}

function MergeModal({
  open,
  onClose,
  ticket,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  ticket: TicketDetail;
  onDone: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [addAssignees, setAddAssignees] = useState(true);
  const [notifyRequesters, setNotifyRequesters] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Tickets que la persona añadió escribiendo su número; se suman a los que
  // propuso la búsqueda, para que las dos listas se traten igual.
  const [typed, setTyped] = useState<DuplicateCandidate[]>([]);
  const [numberDraft, setNumberDraft] = useState("");

  const { data: found = [], isLoading } = useQuery({
    queryKey: [...ticketKeys.all, ticket.id, "duplicates"],
    queryFn: () => listDuplicateCandidates(ticket.id),
    enabled: open,
  });

  // Lo escrito manda: si el mismo ticket llega por los dos caminos, se lista una vez.
  const candidates = [...typed, ...found.filter((item) => !typed.some((t) => t.id === item.id))];

  const lookup = useMutation({
    mutationFn: () => lookupMergeCandidate(ticket.id, numberDraft.trim()),
    onSuccess: (candidate) => {
      setError(null);
      setNumberDraft("");
      setTyped((current) =>
        current.some((item) => item.id === candidate.id) ? current : [candidate, ...current],
      );
      // Se marca solo: escribir su número ya es decir que ese es el duplicado.
      setPicked((current) =>
        current.includes(candidate.id) ? current : [...current, candidate.id],
      );
    },
    onError: (cause) => setError(cause.message),
  });

  // Si el ticket pertenece a un incidente, sus compañeros llegan marcados; el
  // usuario siempre confirma (spec §7.5.1).
  const [primed, setPrimed] = useState(false);

  if (open && !primed && found.length > 0) {
    setPrimed(true);
    setPicked(found.filter((item) => item.sameIncident).map((item) => item.id));
  }

  // Al cerrarse, el modal se olvida de todo: la próxima fusión empieza limpia.
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);

    if (!open) {
      setPrimed(false);
      setPicked([]);
      setTyped([]);
      setNumberDraft("");
      setError(null);
    }
  }

  const merge = useMutation({
    mutationFn: () =>
      mergeTickets(ticket.id, {
        duplicateIds: picked,
        reason: reason.trim(),
        addAssignees,
        notifyRequesters,
      }),
    onSuccess: async () => {
      await onDone();
      setPicked([]);
      setReason("");
      onClose();
    },
    onError: (cause) => setError(cause.message),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Fusionar tickets duplicados"
      wide
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => merge.mutate()}
            disabled={picked.length === 0 || reason.trim().length < 3 || merge.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Confirmar fusión
          </button>
        </>
      }
    >
      {error && <p className="mb-2 text-sm text-red">{error}</p>}

      {/* Lo habitual es que quien fusiona ya sepa cuál es el otro ticket: se
          escribe su número y listo, sin depender de que la búsqueda lo proponga. */}
      <label
        htmlFor="numero-duplicado"
        className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]"
      >
        Número del ticket a fusionar
      </label>
      <div className="mb-4 flex gap-2">
        <input
          id="numero-duplicado"
          value={numberDraft}
          onChange={(event) => setNumberDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && numberDraft.trim()) {
              event.preventDefault();
              lookup.mutate();
            }
          }}
          placeholder="Ej. TK-000076"
          className="min-w-0 flex-1 rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 font-display text-sm tabular text-[var(--content-ink)] outline-none focus:border-accent"
        />
        <button
          type="button"
          onClick={() => lookup.mutate()}
          disabled={!numberDraft.trim() || lookup.isPending}
          className="shrink-0 rounded-lg border border-[var(--content-border)] px-3 py-2 text-sm font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)] disabled:opacity-50"
        >
          {lookup.isPending ? "Buscando…" : "Añadir"}
        </button>
      </div>

      <p className="mb-3 text-sm text-[var(--content-ink-dim)]">
        Y estos son los posibles duplicados en {ticket.area.name}, creados en las últimas 48 h con
        palabras parecidas en el título.
      </p>

      {isLoading ? (
        <p className="text-sm text-[var(--content-ink-dim)]">Buscando duplicados…</p>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-[var(--content-ink-dim)]">
          No se encontraron posibles duplicados.
        </p>
      ) : (
        <ul className="mb-4 space-y-1">
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <label className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-[var(--content-bg)]">
                <input
                  type="checkbox"
                  checked={picked.includes(candidate.id)}
                  onChange={(event) =>
                    setPicked((current) =>
                      event.target.checked
                        ? [...current, candidate.id]
                        : current.filter((id) => id !== candidate.id),
                    )
                  }
                  className="h-4 w-4 accent-accent"
                />
                <span className="font-display text-xs tabular text-[var(--content-ink-dim)]">
                  {formatTicketNumber(candidate.number)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-[var(--content-ink)]">
                  {candidate.title}
                </span>
                {candidate.sameIncident && (
                  <span className="shrink-0 rounded-full bg-amber/15 px-1.5 py-0.5 text-xs font-medium text-amber">
                    Mismo incidente
                  </span>
                )}
                <span className="shrink-0 text-xs text-[var(--content-ink-dim)]">
                  {candidate.requesterName} · {formatWhen(candidate.createdAt)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <div className="mb-1 flex items-center gap-2 text-sm text-[var(--content-ink)]">
        <ArrowRightIcon className="h-3.5 w-3.5 text-[var(--content-ink-dim)]" />
        Ticket principal:{" "}
        <span className="font-display tabular">{formatTicketNumber(ticket.number)}</span>
      </div>
      <p className="mb-3 text-xs text-[var(--content-ink-dim)]">
        Los marcados se cierran con un mensaje que apunta a {formatTicketNumber(ticket.number)}, y
        aquí queda su ficha y su conversación.
      </p>

      <label className="mb-1.5 flex items-center gap-2 text-sm text-[var(--content-ink)]">
        <input
          type="checkbox"
          checked={addAssignees}
          onChange={(event) => setAddAssignees(event.target.checked)}
          className="h-4 w-4 accent-accent"
        />
        Añadir a los responsables de los duplicados
      </label>
      <label className="mb-3 flex items-center gap-2 text-sm text-[var(--content-ink)]">
        <input
          type="checkbox"
          checked={notifyRequesters}
          onChange={(event) => setNotifyRequesters(event.target.checked)}
          className="h-4 w-4 accent-accent"
        />
        Avisar a los solicitantes
      </label>

      <label className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
        Motivo (obligatorio)
      </label>
      <input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="Ej. Mismo fallo de wifi en Ventas"
        className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
      />
    </Modal>
  );
}

function ResolveModal({
  open,
  onClose,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (note: string) => void;
}) {
  const [note, setNote] = useState("");

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Resolver el ticket"
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          <button
            onClick={() => {
              onConfirm(note.trim());
              setNote("");
            }}
            disabled={note.trim().length < 3}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            Marcar como resuelto
          </button>
        </>
      }
    >
      <label
        htmlFor="nota-solucion"
        className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]"
      >
        Nota de solución (obligatoria)
      </label>
      <textarea
        id="nota-solucion"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        rows={3}
        placeholder="¿Cómo se resolvió el problema?"
        className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] p-2.5 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
      />
      <p className="mt-2 text-xs text-[var(--content-ink-dim)]">
        La nota se publica en la conversación: es lo que el solicitante lee al confirmar.
      </p>
    </Modal>
  );
}
