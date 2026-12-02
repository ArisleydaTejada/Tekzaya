import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import {
  ACTIVE_TICKET_STATUSES,
  formatTicketNumber,
  isSettledStatus,
  isRequester,
  isSupervisorOf,
  planAutoAssignment,
  PRIORITIES,
  SETTLED_TICKET_STATUSES,
  PRIORITY_LABEL,
  TICKET_STATUS_LABEL,
  type AreaWorkloadMember,
  type AutoAssignment,
  type MeResponse,
  type Priority,
  type TicketListItem,
  type TicketListQuery,
  type TicketScope,
  type TicketSort,
  type TicketStatus,
  TICKET_STATUSES,
  TICKET_SCOPES,
} from "@tekzaya/shared";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useRowLink } from "../lib/useRowLink";
import { ticketsCsvUrl } from "../api/stats";
import {
  areaKeys,
  listAreaWorkload,
  listTickets,
  mergeTickets,
  setAssignees,
  takeTicket,
  ticketKeys,
  updateTicket,
} from "../api/tickets";
import { useAuth } from "../auth/AuthContext";
import { useHasFeature } from "../auth/plan";
import { Avatar, AvatarStack } from "../components/Avatar";
import { AreaTag, PriorityBadge, StatusBadge } from "../components/badges";
import { SlaTimeline } from "../components/SlaTimeline";
import {
  AlertIcon,
  DownloadIcon,
  GroupIcon,
  KanbanIcon,
  ListIcon,
  MergeIcon,
  PaperclipIcon,
  SearchIcon,
  SparkleIcon,
  StarIcon,
  UserPlusIcon,
} from "../components/icons";
import { AwayTag, LoadBar } from "../components/Workload";
import { MemberOrderToggle, sortMembers, type MemberOrder } from "../components/MemberOrder";
import { Modal } from "../components/Modal";
import { PageHeader } from "../components/PageHeader";
import { Plate } from "../components/Plate";
import { formatWhen } from "../lib/format";
import { useOverflowFade } from "../lib/useOverflowFade";
import { oneOf } from "../lib/oneOf";

const VIEW_MODES = ["lista", "grupos", "kanban"] as const;

type ViewMode = (typeof VIEW_MODES)[number];

/**
 * "Sin asignar" abre porque nadie lo mira aún; "Mis solicitudes" baja: es de quien pide, no de quien atiende.
 * "Resueltos" va antes de "Todos": es el archivo.
 */
const TABS: { scope: TicketScope; label: string }[] = [
  { scope: "unassigned", label: "Sin asignar" },
  { scope: "assigned", label: "Asignados a mí" },
  { scope: "area", label: "Mi área" },
  { scope: "mine", label: "Mis solicitudes" },
  { scope: "settled", label: "Resueltos" },
  { scope: "all", label: "Todos" },
];

/** El solicitante no atiende su área: solo sigue lo que pidió (docs/DOCUMENTACION_TECNICA.md §13.2). */
const REQUESTER_TABS: { scope: TicketScope; label: string }[] = [
  { scope: "mine", label: "Mis solicitudes" },
  { scope: "settled", label: "Resueltas" },
];

/** Solo los estados que la pestaña puede contener: el alcance ya descartó, por ejemplo, los cerrados. */
function statusOptionsFor(scope: TicketScope): readonly TicketStatus[] {
  if (scope === "settled") return SETTLED_TICKET_STATUSES;

  if (scope === "mine" || scope === "all") return ALL_FILTER_STATUSES;

  return ACTIVE_TICKET_STATUSES;
}

const ALL_FILTER_STATUSES: TicketStatus[] = [
  "open",
  "assigned",
  "in_progress",
  "on_hold",
  "resolved",
  "closed",
  "cancelled",
];

const KANBAN_STATUSES: TicketStatus[] = [
  "open",
  "assigned",
  "in_progress",
  "on_hold",
  "resolved",
];

const PAGE_SIZE = 25;

/** Ancho de una columna del Kanban más el hueco entre columnas (`w-72` + `gap-3`). */
const KANBAN_COLUMN_STEP = 300;

/**
 * Con teclado, las flechas saltan de columna en columna en vez de avanzar 25 px:
 * moverse a «En progreso» no puede costar doce pulsaciones (spec §13).
 */
const kanbanKeyboardCoordinates: KeyboardCoordinateGetter = (event, { currentCoordinates }) => {
  if (event.code === "ArrowRight") {
    return { ...currentCoordinates, x: currentCoordinates.x + KANBAN_COLUMN_STEP };
  }

  if (event.code === "ArrowLeft") {
    return { ...currentCoordinates, x: currentCoordinates.x - KANBAN_COLUMN_STEP };
  }

  return undefined;
};

/** Lo que oye un lector de pantalla al mover una tarjeta; dnd-kit lo trae en inglés. */
function kanbanAnnouncements(tickets: TicketListItem[]): Announcements {
  const nameOf = (id: string | number) => {
    const ticket = tickets.find((item) => item.id === id);

    return ticket ? formatTicketNumber(ticket.number) : "El ticket";
  };

  const columnOf = (id: string | number) => {
    const status = oneOf(TICKET_STATUSES, id);

    return status ? TICKET_STATUS_LABEL[status] : String(id);
  };

  return {
    onDragStart: ({ active }) => `${nameOf(active.id)} levantado.`,
    onDragOver: ({ active, over }) =>
      over ? `${nameOf(active.id)} sobre la columna ${columnOf(over.id)}.` : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? `${nameOf(active.id)} soltado en ${columnOf(over.id)}.`
        : `${nameOf(active.id)} soltado fuera de las columnas.`,
    onDragCancel: ({ active }) => `Movimiento de ${nameOf(active.id)} cancelado.`,
  };
}

const KANBAN_INSTRUCTIONS =
  "Pulsa Espacio o Intro para levantar la tarjeta, las flechas izquierda y derecha para " +
  "cambiar de columna, y Espacio o Intro otra vez para soltarla. Escape cancela.";

/** `setAssignees` sustituye la lista entera, así que "sumar" envía la unión de los de antes y los nuevos. */
type AssignMode = "add" | "replace";

export default function TicketsPage() {
  const queryClient = useQueryClient();
  const { me } = useAuth();
  /*
   * Pestaña, prioridad y vista arrancan de la URL: las fichas del tablero enlazan a
   * "?scope=area&priority=urgent" y la vista kanban se puede compartir o recargar.
   */
  const [params, setParams] = useSearchParams();
  const tabsFade = useOverflowFade<HTMLDivElement>();
  const requester = Boolean(me && isRequester(me));
  const tabs = requester ? REQUESTER_TABS : TABS;
  // Sin pestaña en la URL se abre "Asignados a mí": lo primero es lo que le toca a quien entra.
  // Si el enlace pide otra (las fichas del tablero), manda el enlace.
  const [scopeState, setScope] = useState<TicketScope>(() => oneOf(TICKET_SCOPES, params.get("scope") ?? "") ?? "assigned");
  // Una pestaña que su rol no tiene (un enlace viejo, "Asignados a mí" por defecto) cae en la primera.
  const scope = tabs.some((tab) => tab.scope === scopeState) ? scopeState : tabs[0]!.scope;
  const [viewState, setViewState] = useState<ViewMode>(() => oneOf(VIEW_MODES, params.get("vista") ?? "") ?? "lista");
  // Kanban y grupos son para quien mueve tickets; quien solo pide ve la lista.
  const view: ViewMode = requester ? "lista" : viewState;
  const [search, setSearch] = useState(() => params.get("q") ?? "");
  // La búsqueda de la barra lateral llega como "?q=": si cambia estando ya aquí, se adopta.
  const [lastQuery, setLastQuery] = useState(params.get("q"));

  // Las fichas del tablero del solicitante enlazan a "?status=on_hold".
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "">(() => oneOf(TICKET_STATUSES, params.get("status") ?? "") ?? "");
  const [priorityFilter, setPriorityFilter] = useState<Priority | "">(() => oneOf(PRIORITIES, params.get("priority") ?? "") ?? "");

  function setView(next: ViewMode) {
    setViewState(next);
    setParams(
      (current) => {
        const updated = new URLSearchParams(current);

        if (next === "lista") updated.delete("vista");
        else updated.set("vista", next);

        return updated;
      },
      { replace: true },
    );
  }

  const [page, setPage] = useState(1);

  if (params.get("q") !== lastQuery) {
    setLastQuery(params.get("q"));
    setSearch(params.get("q") ?? "");
    setScope(oneOf(TICKET_SCOPES, params.get("scope") ?? "") ?? scope);
    setPage(1);
  }

  const [moveError, setMoveError] = useState<string | null>(null);
  const [sort, setSort] = useState<TicketSort>("sla");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  // Los tickets marcados, por id. Se guardan sueltos y no como indices de la
  // pagina: cambiar de pagina o de orden no debe deshacer lo ya marcado.
  const [selected, setSelected] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);

  const query: Partial<TicketListQuery> = {
    scope,
    page,
    limit: view === "kanban" ? 100 : PAGE_SIZE,
    sort,
    dir,
    q: search.trim() || undefined,
    status: statusFilter ? [statusFilter] : undefined,
    priority: priorityFilter ? [priorityFilter] : undefined,
  };

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ticketKeys.list(query),
    queryFn: () => listTickets(query),
    placeholderData: (previous) => previous,
  });

  // Los contadores de las pestañas son la misma consulta pidiendo una sola fila:
  // lo que interesa de la respuesta es el total, no los tickets.
  const counts = useQueries({
    queries: tabs.map((tab) => ({
      queryKey: [...ticketKeys.list({ scope: tab.scope, limit: 1 }), "count"],
      queryFn: () => listTickets({ scope: tab.scope, limit: 1 }),
      staleTime: 30_000,
    })),
  });

  function resetFilters() {
    setSearch("");
    setStatusFilter("");
    setPriorityFilter("");
    setPage(1);
  }

  function changeScope(next: TicketScope) {
    setScope(next);
    setPage(1);
    setSelected([]);

    // El estado elegido puede no existir en la pestaña de destino —"Cerrado" al
    // saltar de Resueltos a Mi área—, y arrastrarlo dejaría la tabla vacía.
    if (statusFilter && !statusOptionsFor(next).includes(statusFilter)) setStatusFilter("");
  }

  /** Ordena el servidor: la tabla está paginada y reordenar las 25 filas visibles no ordena los tickets. */
  function sortBy(column: TicketSort) {
    if (sort === column) {
      setDir((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSort(column);
      setDir("asc");
    }

    setPage(1);
  }

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / (query.limit ?? PAGE_SIZE)));

  async function moveTo(ticket: TicketListItem, status: TicketStatus, note?: string) {
    setMoveError(null);

    try {
      await updateTicket(ticket.id, { status, note: note || undefined });
      await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
    } catch (cause) {
      // El tablero vuelve solo a su sitio: la tarjeta nunca se movió en la base.
      setMoveError(cause instanceof Error ? cause.message : "No se pudo mover el ticket");
    }
  }

  /** Soltar en «Asignado» asigna a quien arrastra; el servidor pone el estado al guardar responsables. */
  async function takeOnDrop(ticket: TicketListItem) {
    setMoveError(null);

    try {
      await takeTicket(ticket.id);
      await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
    } catch (cause) {
      setMoveError(cause instanceof Error ? cause.message : "No se pudo asignar el ticket");
    }
  }

  /** Lo mismo, pero el supervisor elige a quién en vez de quedárselo. */
  async function assignOnDrop(ticket: TicketListItem, assigneeIds: string[]) {
    setMoveError(null);

    try {
      await setAssignees(ticket.id, { assigneeIds });
      await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
    } catch (cause) {
      setMoveError(cause instanceof Error ? cause.message : "No se pudo asignar el ticket");
    }
  }

  const picked = items.filter((ticket) => selected.includes(ticket.id));

  /** De uno en uno porque el servidor asigna ticket a ticket; si alguno falla, el aviso dice cuál. */
  async function takeSelected() {
    setMoveError(null);

    for (const ticket of picked) {
      try {
        await takeTicket(ticket.id);
      } catch (cause) {
        setMoveError(
          `${formatTicketNumber(ticket.number)}: ${
            cause instanceof Error ? cause.message : "no se pudo asignar"
          }`,
        );
        break;
      }
    }

    setSelected([]);
    await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
  }

  /** Lo mismo para el supervisor, con la gente que eligió en el modal. */
  async function assignSelected(assigneeIds: string[], mode: AssignMode) {
    setMoveError(null);

    for (const ticket of picked) {
      try {
        // "Sumar" se resuelve ticket a ticket, porque cada uno parte de los suyos.
        const next =
          mode === "add"
            ? [...new Set([...ticket.assignees.map((person) => person.id), ...assigneeIds])]
            : assigneeIds;

        await setAssignees(ticket.id, { assigneeIds: next });
      } catch (cause) {
        setMoveError(
          `${formatTicketNumber(ticket.number)}: ${
            cause instanceof Error ? cause.message : "no se pudo asignar"
          }`,
        );
        break;
      }
    }

    setAssignOpen(false);
    setSelected([]);
    await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
  }

  /** El reparto automático ya confirmado: cada ticket a su persona, de uno en uno. */
  async function autoAssignSelected(plan: AutoAssignment[]) {
    setMoveError(null);

    for (const { ticketId, assigneeId } of plan) {
      try {
        await setAssignees(ticketId, { assigneeIds: [assigneeId] });
      } catch (cause) {
        const ticket = picked.find((item) => item.id === ticketId);
        setMoveError(
          `${ticket ? formatTicketNumber(ticket.number) : "Un ticket"}: ${
            cause instanceof Error ? cause.message : "no se pudo asignar"
          }`,
        );
        break;
      }
    }

    setAssignOpen(false);
    setSelected([]);
    await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
    await queryClient.invalidateQueries({ queryKey: areaKeys.all });
  }

  return (
    <div>
      <PageHeader
        title={requester ? "Mis solicitudes" : "Tickets"}
        actions={
          /*
           * El CSV lo arma el servidor con los filtros actuales: trae todo lo que coincide
           * y garantiza que nunca lleve notas internas (spec §7.2.4).
           */
          <a
            href={ticketsCsvUrl(query)}
            className={`flex items-center gap-1.5 rounded-lg border border-[var(--content-border)] bg-[var(--content-surface)] px-3 py-2 text-xs font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)] ${
              total === 0 ? "pointer-events-none opacity-50" : ""
            }`}
          >
            <DownloadIcon className="h-3.5 w-3.5" /> Exportar CSV
          </a>
        }
      />

      {/* En el móvil no caben las seis pestañas: el borde se difumina mientras quedan más a la derecha. */}
      <div
        ref={tabsFade.ref}
        className={`mb-4 flex gap-1 overflow-x-auto shadow-[inset_0_-1px_0_var(--content-border)] [scrollbar-width:none] ${tabsFade.fadeClass}`}
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.scope}
            aria-pressed={scope === tab.scope}
            onClick={() => changeScope(tab.scope)}
            // La activa es una pestaña de carpeta: fondo de tarjeta y borde arriba y a los lados,
            // y tapa la línea inferior de la fila (una sombra interior del contenedor).
            className={`relative flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-lg px-3 py-2.5 text-sm font-medium transition-colors ${
              scope === tab.scope
                ? "text-accent-ink"
                : "text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
            }`}
          >
            {scope === tab.scope && (
              <motion.span
                layoutId="tickets-tab"
                aria-hidden="true"
                className="absolute inset-0 rounded-t-lg border border-b-0 border-[var(--content-border)] bg-[var(--content-surface)]"
                transition={{ type: "spring", duration: 0.3, bounce: 0.1 }}
              />
            )}
            <span className="relative">{tab.label}</span>
            <span
              className={`relative rounded-full px-1.5 py-0.5 font-display text-[10px] tabular ${
                scope === tab.scope ? "bg-accent/10" : "bg-[var(--content-surface)]"
              }`}
            >
              {counts[index]?.data?.total ?? "—"}
            </span>
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] max-w-xs flex-1">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--content-ink-dim)]" />
          <input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            aria-label="Buscar tickets"
            placeholder="Buscar por número o título…"
            className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-surface)] py-2 pl-9 pr-3 text-sm text-[var(--content-ink)] outline-none placeholder:text-[var(--content-ink-dim)] focus:border-accent focus:ring-2 focus:ring-accent/25"
          />
        </div>
        <select
          aria-label="Filtrar por estado"
          value={statusFilter}
          onChange={(event) => {
            setStatusFilter(oneOf(TICKET_STATUSES, event.target.value) ?? "");
            setPage(1);
          }}
          className="rounded-lg border border-[var(--field-border)] bg-[var(--content-surface)] px-2.5 py-2 text-sm text-[var(--content-ink)]"
        >
          <option value="">Todos los estados</option>
          {statusOptionsFor(scope).map((status) => (
            <option key={status} value={status}>
              {TICKET_STATUS_LABEL[status]}
            </option>
          ))}
        </select>
        <select
          aria-label="Filtrar por prioridad"
          value={priorityFilter}
          onChange={(event) => {
            setPriorityFilter(oneOf(PRIORITIES, event.target.value) ?? "");
            setPage(1);
          }}
          className="rounded-lg border border-[var(--field-border)] bg-[var(--content-surface)] px-2.5 py-2 text-sm text-[var(--content-ink)]"
        >
          <option value="">Toda prioridad</option>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {PRIORITY_LABEL[priority]}
            </option>
          ))}
        </select>
        {!requester && (
        <div className="ml-auto flex rounded-lg border border-[var(--content-border)] bg-[var(--content-surface)] p-0.5">
          {(
            [
              { id: "lista", label: "Lista", icon: ListIcon },
              { id: "grupos", label: "Grupos", icon: GroupIcon },
              { id: "kanban", label: "Kanban", icon: KanbanIcon },
            ] satisfies { id: ViewMode; label: string; icon: typeof ListIcon }[]
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              aria-pressed={view === id}
              onClick={() => {
                setView(id);
                setPage(1);
              }}
              className={`relative flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                view === id ? "text-white" : "text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
              }`}
            >
              {view === id && (
                <motion.span
                  layoutId="tickets-view"
                  aria-hidden="true"
                  className="absolute inset-0 rounded-md bg-accent"
                  transition={{ type: "spring", duration: 0.3, bounce: 0.1 }}
                />
              )}
              <Icon className="relative h-3.5 w-3.5" aria-hidden="true" /> <span className="relative">{label}</span>
            </button>
          ))}
        </div>
        )}
      </div>

      {moveError && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red"
        >
          {moveError}
        </div>
      )}

      {view === "lista" && selected.length > 0 && (
        <SelectionBar
          tickets={items}
          selected={selected}
          me={me}
          onClear={() => setSelected([])}
          onMerge={() => setMergeOpen(true)}
          onAssign={() => setAssignOpen(true)}
          onTake={() => void takeSelected()}
        />
      )}

      {isError ? (
        <Plate className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-red">
            {error instanceof Error ? error.message : "No se pudieron cargar los tickets."}
          </p>
        </Plate>
      ) : isLoading ? (
        <Plate className="flex items-center justify-center py-16">
          <span
            className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent"
            aria-label="Cargando tickets"
          />
        </Plate>
      ) : items.length === 0 ? (
        <Plate className="flex flex-col items-center gap-3 py-16 text-center">
          <p className="text-sm text-[var(--content-ink-dim)]">
            Ningún ticket coincide con los filtros.
          </p>
          <button
            onClick={resetFilters}
            className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
          >
            Limpiar filtros
          </button>
        </Plate>
      ) : view === "lista" ? (
        <div key="lista" className="fade-in">
        <ListView
          tickets={items}
          sort={sort}
          dir={dir}
          onSort={sortBy}
          selected={selected}
          onSelectedChange={setSelected}
          selectable={!requester}
          sameArea={scope === "area"}
        />
        </div>
      ) : view === "grupos" ? (
        <div key="grupos" className="fade-in">
          <GroupedView tickets={items} />
        </div>
      ) : (
        <div key="kanban" className="fade-in">
        <KanbanView
          tickets={items}
          me={me}
          onMove={moveTo}
          onTake={takeOnDrop}
          onAssign={assignOnDrop}
        />
        </div>
      )}

      <AssignTicketsModal
        tickets={assignOpen ? picked : []}
        me={me}
        onClose={() => setAssignOpen(false)}
        onConfirm={assignSelected}
        onAutoAssign={autoAssignSelected}
      />

      <MergeSelectionModal
        open={mergeOpen}
        tickets={picked}
        onClose={() => setMergeOpen(false)}
        onDone={async () => {
          setMergeOpen(false);
          setSelected([]);
          await queryClient.invalidateQueries({ queryKey: ticketKeys.all });
        }}
      />

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--content-ink-dim)]">
          Mostrando {items.length} de {total} tickets.
        </p>
        {view !== "kanban" && lastPage > 1 && (
          <div className="flex items-center gap-2 text-xs">
            <button
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page <= 1}
              className="rounded-lg border border-[var(--content-border)] px-2.5 py-1.5 font-medium text-[var(--content-ink)] disabled:opacity-40"
            >
              Anterior
            </button>
            <span className="tabular text-[var(--content-ink-dim)]">
              {page} / {lastPage}
            </span>
            <button
              onClick={() => setPage((current) => Math.min(lastPage, current + 1))}
              disabled={page >= lastPage}
              className="rounded-lg border border-[var(--content-border)] px-2.5 py-1.5 font-medium text-[var(--content-ink)] disabled:opacity-40"
            >
              Siguiente
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Fusionar necesita dos: con uno, el botón sigue visible pero apagado y dice por qué. Repartir
 * depende del rol: supervisor y administrador eligen a quién; el resto se los queda (spec §7.4).
 */
function SelectionBar({
  tickets,
  selected,
  me,
  onClear,
  onMerge,
  onAssign,
  onTake,
}: {
  tickets: TicketListItem[];
  selected: string[];
  me: MeResponse | null;
  onClear: () => void;
  onMerge: () => void;
  onAssign: () => void;
  onTake: () => void;
}) {
  const picked = tickets.filter((ticket) => selected.includes(ticket.id));
  // Lo que no está en esta página no se puede comprobar aquí; el servidor lo
  // vuelve a validar entero antes de fusionar ni asignar nada.
  const areas = new Set(picked.map((ticket) => ticket.area.id));
  const settled = picked.filter((ticket) => isSettledStatus(ticket.status));

  const problem =
    selected.length < 2
      ? "Marca al menos dos tickets para fusionarlos"
      : areas.size > 1
        ? "Solo se fusionan tickets de la misma área; transfiere primero uno de ellos"
        : settled.length > 0
          ? `${formatTicketNumber(settled[0]!.number)} ya está cerrado y no se puede fusionar`
          : null;

  // Quien supervisa todas las áreas marcadas reparte; quien solo pertenece a
  // ellas se los queda. El administrador entra por las dos puertas.
  const supervises = picked.length > 0 && Boolean(me) && picked.every((ticket) => isSupervisorOf(me!, ticket.area.id));

  const belongs =
    picked.length > 0 &&
    Boolean(me) &&
    picked.every((ticket) => me!.role === "admin" || ticket.area.id === me!.areaId);

  const assignProblem =
    settled.length > 0
      ? `${formatTicketNumber(settled[0]!.number)} ya está cerrado y no se puede asignar`
      : supervises && areas.size > 1
        ? "Solo se asignan juntos tickets de la misma área"
        : null;

  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2">
      <span className="text-sm font-medium text-[var(--content-ink)]">
        {selected.length} {selected.length === 1 ? "ticket seleccionado" : "tickets seleccionados"}
      </span>
      <button
        onClick={onMerge}
        disabled={problem !== null}
        title={problem ?? "Fusionar los tickets marcados"}
        className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
      >
        <MergeIcon className="h-3.5 w-3.5" /> Fusionar tickets
      </button>
      {(supervises || belongs) && (
        <button
          onClick={supervises ? onAssign : onTake}
          disabled={assignProblem !== null}
          title={
            assignProblem ??
            (supervises ? "Elegir quién atiende los tickets marcados" : "Quedarte los tickets marcados")
          }
          className="flex items-center gap-1.5 rounded-lg border border-[var(--content-border)] bg-[var(--content-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--content-ink)] hover:bg-[var(--content-bg)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <UserPlusIcon className="h-3.5 w-3.5" /> {supervises ? "Asignar" : "Asignármelo"}
        </button>
      )}
      {problem && selected.length >= 2 && <span className="text-xs text-amber">{problem}</span>}
      {assignProblem && <span className="text-xs text-amber">{assignProblem}</span>}
      <button
        onClick={onClear}
        className="ml-auto text-xs font-medium text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
      >
        Limpiar selección
      </button>
    </div>
  );
}

/** Lo único que hay que preguntar es cuál queda como principal; por defecto, el más antiguo. */
function MergeSelectionModal({
  open,
  tickets,
  onClose,
  onDone,
}: {
  open: boolean;
  tickets: TicketListItem[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const oldest = [...tickets].sort((a, b) => a.number - b.number)[0];
  const [principalId, setPrincipalId] = useState("");
  const [reason, setReason] = useState("");
  const [addAssignees, setAddAssignees] = useState(true);
  const [notifyRequesters, setNotifyRequesters] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);

    if (open) {
      setPrincipalId(oldest?.id ?? "");
      setReason("");
      setError(null);
    }
  }

  const principal = tickets.find((ticket) => ticket.id === principalId) ?? oldest;
  const duplicates = tickets.filter((ticket) => ticket.id !== principal?.id);

  const merge = useMutation({
    mutationFn: () =>
      mergeTickets(principal!.id, {
        duplicateIds: duplicates.map((ticket) => ticket.id),
        reason: reason.trim(),
        addAssignees,
        notifyRequesters,
      }),
    onSuccess: onDone,
    onError: (cause: Error) => setError(cause.message),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Fusionar ${tickets.length} tickets`}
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
            disabled={!principal || reason.trim().length < 3 || merge.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {merge.isPending ? "Fusionando…" : "Confirmar fusión"}
          </button>
        </>
      }
    >
      {error && <p className="mb-2 text-sm text-red">{error}</p>}

      <p className="mb-3 text-sm text-[var(--content-ink-dim)]">
        Elige cuál se queda abierto. Los demás se cerrarán con un mensaje que apunta a él, y su
        conversación se leerá desde ahí.
      </p>

      <ul className="mb-4 space-y-1">
        {tickets.map((ticket) => (
          <li key={ticket.id}>
            <label className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-[var(--content-bg)]">
              <input
                type="radio"
                name="principal"
                checked={principal?.id === ticket.id}
                onChange={() => setPrincipalId(ticket.id)}
                className="h-4 w-4 accent-accent"
              />
              <span className="font-display text-xs tabular text-[var(--content-ink-dim)]">
                {formatTicketNumber(ticket.number)}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm text-[var(--content-ink)]">
                {ticket.title}
              </span>
              {principal?.id === ticket.id ? (
                <span className="shrink-0 rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent-ink">
                  Principal
                </span>
              ) : (
                <span className="shrink-0 text-xs text-[var(--content-ink-dim)]">se cierra</span>
              )}
              <span className="shrink-0 text-xs text-[var(--content-ink-dim)]">
                {ticket.requester.name} · {formatWhen(ticket.createdAt)}
              </span>
            </label>
          </li>
        ))}
      </ul>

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

function TicketLink({ ticket }: { ticket: TicketListItem }) {
  return (
    <Link
      to={`/tickets/${formatTicketNumber(ticket.number)}`}
      // `j`/`k` recorren estas filas; el title deja leer el título completo cuando se corta.
      data-nav-row
      title={ticket.title}
      className="flex min-w-0 items-center gap-1.5 hover:underline"
    >
      <span className="truncate">{ticket.title}</span>
      {ticket.attachmentsCount > 0 && (
        <PaperclipIcon className="h-3.5 w-3.5 shrink-0 text-[var(--content-ink-dim)]" />
      )}
    </Link>
  );
}

/** Cabecera que ordena al pulsarla; sin `column` es una cabecera normal. */
function Th({
  label,
  column,
  sort,
  dir,
  onSort,
}: {
  label: string;
  column?: TicketSort;
  sort?: TicketSort;
  dir?: "asc" | "desc";
  onSort?: (column: TicketSort) => void;
}) {
  if (!column || !onSort) {
    return <th className="px-3 py-2.5 font-medium">{label}</th>;
  }

  const active = sort === column;

  return (
    <th
      className="px-3 py-2.5 font-medium"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        onClick={() => onSort(column)}
        className={`flex items-center gap-1 whitespace-nowrap hover:text-[var(--content-ink)] ${
          active ? "text-[var(--content-ink)]" : ""
        }`}
      >
        {label}
        <span aria-hidden="true" className={active ? "" : "opacity-0"}>
          {dir === "asc" ? "↑" : "↓"}
        </span>
      </button>
    </th>
  );
}

function ListView({
  tickets,
  sort,
  dir,
  onSort,
  selected,
  onSelectedChange,
  selectable = true,
  sameArea = false,
}: {
  tickets: TicketListItem[];
  sort: TicketSort;
  dir: "asc" | "desc";
  onSort: (column: TicketSort) => void;
  selected: string[];
  onSelectedChange: (next: string[]) => void;
  /** Sin casillas: quien solo pide no tiene acciones masivas que hacer. */
  selectable?: boolean;
  /** Todas las filas son del área de quien mira: no hace falta repetir el chip. */
  sameArea?: boolean;
}) {
  const rowLink = useRowLink();
  const pageIds = tickets.map((ticket) => ticket.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));

  function toggle(id: string, checked: boolean) {
    onSelectedChange(
      checked ? [...selected, id] : selected.filter((current) => current !== id),
    );
  }

  // La casilla de la cabecera solo manda sobre lo que se está viendo: marcar la
  // página no debe tocar lo que se marcó en otra.
  function togglePage(checked: boolean) {
    onSelectedChange(
      checked
        ? [...selected, ...pageIds.filter((id) => !selected.includes(id))]
        : selected.filter((id) => !pageIds.includes(id)),
    );
  }

  return (
    <>
      {/* Hasta `lg`, tarjetas: la tabla de diez columnas solo cabe con la barra lateral a la vista. */}
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:hidden">
        {tickets.map((ticket) => {
          const number = formatTicketNumber(ticket.number);
          const isSelected = selected.includes(ticket.id);

          return (
            <li
              key={ticket.id}
              {...rowLink(`/tickets/${number}`)}
              className={`flex cursor-pointer gap-1 rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] py-1.5 pr-3 hover:border-accent/40 ${
                isSelected ? "bg-accent/5" : ""
              }`}
            >
              {selectable ? (
                <label className="flex shrink-0 cursor-pointer items-start p-3">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={(event) => toggle(ticket.id, event.target.checked)}
                    aria-label={`Seleccionar ${number}`}
                    className="h-4 w-4 accent-accent"
                  />
                </label>
              ) : (
                <span className="w-3 shrink-0" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1 py-1.5">
                <span className="flex items-center justify-between gap-2">
                  <span className="font-display text-xs tabular text-[var(--content-ink-dim)]">{number}</span>
                  <PriorityBadge priority={ticket.priority} />
                </span>
                <span className="mt-0.5 block font-medium text-[var(--content-ink)]">
                  <TicketLink ticket={ticket} />
                </span>
                {ticket.incidentLabel && (
                  <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-amber">
                    <AlertIcon className="h-3 w-3 shrink-0" />
                    <span className="truncate">{ticket.incidentLabel}</span>
                  </span>
                )}
                <span className="mt-1 block truncate text-xs text-[var(--content-ink-dim)]">
                  {ticket.requester.name} · {ticket.area.name}
                  {ticket.categoryName && ` · ${ticket.categoryName}`}
                </span>
                <span className="mt-2 flex flex-wrap items-center gap-2">
                  <StatusBadge status={ticket.status} />
                  <SlaTimeline sla={ticket} status={ticket.status} />
                  <span className="ml-auto">
                    {ticket.assignees.length ? (
                      <AvatarStack users={ticket.assignees} />
                    ) : (
                      <span className="text-xs text-[var(--content-ink-dim)]">Sin asignar</span>
                    )}
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <Plate className="relative hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[1040px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--content-border)] text-left text-xs text-[var(--content-ink-dim)]">
              {selectable && (
                <th className="w-10 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={allOnPage}
                    onChange={(event) => togglePage(event.target.checked)}
                    aria-label="Seleccionar los tickets de esta página"
                    className="h-4 w-4 accent-accent"
                  />
                </th>
              )}
              <Th label="ID" column="number" sort={sort} dir={dir} onSort={onSort} />
              <Th label="Estado" column="status" sort={sort} dir={dir} onSort={onSort} />
              <Th label="Título" column="title" sort={sort} dir={dir} onSort={onSort} />
              <Th label="Solicitante" column="requester" sort={sort} dir={dir} onSort={onSort} />
              <Th label={sameArea ? "Categoría" : "Área / categoría"} column="area" sort={sort} dir={dir} onSort={onSort} />
              {/* Un ticket puede tener varios responsables: no hay un valor por el
                  que ordenar sin inventarse cuál de ellos manda. */}
              <Th label="Responsables" />
              <Th label="Creado" column="created" sort={sort} dir={dir} onSort={onSort} />
              <Th label="SLA" column="sla" sort={sort} dir={dir} onSort={onSort} />
              <Th label="Prioridad" column="priority" sort={sort} dir={dir} onSort={onSort} />
            </tr>
          </thead>
          <tbody>
            {tickets.map((ticket) => (
              <tr
                key={ticket.id}
                // Toda la fila abre el ticket; el enlace del título sigue para el teclado.
                {...rowLink(`/tickets/${formatTicketNumber(ticket.number)}`)}
                className={`cursor-pointer border-b border-[var(--content-border)] last:border-0 hover:bg-[var(--content-bg)] ${
                  selected.includes(ticket.id) ? "bg-accent/5" : ""
                }`}
              >
                {selectable && (
                  <td className="px-3 py-2.5">
                    <input
                      type="checkbox"
                      checked={selected.includes(ticket.id)}
                      onChange={(event) => toggle(ticket.id, event.target.checked)}
                      aria-label={`Seleccionar ${formatTicketNumber(ticket.number)}`}
                      className="h-4 w-4 accent-accent"
                    />
                  </td>
                )}
                <td className="whitespace-nowrap px-3 py-2.5 font-display tabular text-[var(--content-ink)]">
                  {formatTicketNumber(ticket.number)}
                </td>
                <td className="px-3 py-2.5">
                  <StatusBadge status={ticket.status} />
                </td>
                <td className="max-w-[220px] px-3 py-2.5 text-[var(--content-ink)]">
                  <TicketLink ticket={ticket} />
                  {ticket.incidentLabel && (
                    <span
                      title={`Incidente: ${ticket.incidentLabel}`}
                      className="mt-0.5 flex items-center gap-1 text-xs font-medium text-amber"
                    >
                      <AlertIcon className="h-3 w-3 shrink-0" />
                      <span className="truncate">{ticket.incidentLabel}</span>
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-[var(--content-ink-dim)]">
                  {ticket.requester.name}
                </td>
                <td className="px-3 py-2.5">
                  {/* En "Mi área" todas las filas son de la misma área: el chip repetido solo
                      hacía saltar de línea la categoría. Basta con la categoría. */}
                  {!sameArea && <AreaTag area={ticket.area} />}
                  {ticket.categoryName && (
                    <span className={`${sameArea ? "" : "ml-1.5 "}text-xs text-[var(--content-ink-dim)]`}>
                      {ticket.categoryName}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  {ticket.assignees.length ? (
                    <AvatarStack users={ticket.assignees} />
                  ) : (
                    <span className="text-xs text-[var(--content-ink-dim)]">Sin asignar</span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-[var(--content-ink-dim)]">
                  {formatWhen(ticket.createdAt)}
                </td>
                <td className="px-3 py-2.5">
                  {/* El margen, no el adjetivo: entre veinte filas lo que se
                      compara es cuánto falta, y el detalle se abre encima. */}
                  <SlaTimeline sla={ticket} status={ticket.status} />
                </td>
                <td className="px-3 py-2.5">
                  <PriorityBadge priority={ticket.priority} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Plate>
    </>
  );
}

function GroupedView({ tickets }: { tickets: TicketListItem[] }) {
  const groups = useMemo(() => {
    const map = new Map<TicketStatus, TicketListItem[]>();

    for (const ticket of tickets) {
      map.set(ticket.status, [...(map.get(ticket.status) ?? []), ticket]);
    }

    return [...map.entries()];
  }, [tickets]);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  return (
    <div className="flex flex-col gap-3">
      {groups.map(([status, group]) => (
        <Plate key={status} className="overflow-hidden">
          <button
            onClick={() => setCollapsed((current) => ({ ...current, [status]: !current[status] }))}
            className="flex w-full items-center justify-between px-4 py-3 text-left"
          >
            <span className="flex items-center gap-2 font-display text-sm font-semibold uppercase tracking-wide text-[var(--content-ink)]">
              <StatusBadge status={status} /> {group.length}
            </span>
            <span className="text-xs text-[var(--content-ink-dim)]">
              {collapsed[status] ? "Mostrar" : "Ocultar"}
            </span>
          </button>
          {!collapsed[status] && (
            <ul className="divide-y divide-[var(--content-border)] border-t border-[var(--content-border)]">
              {group.map((ticket) => (
                <li key={ticket.id}>
                  <Link
                    to={`/tickets/${formatTicketNumber(ticket.number)}`}
                    className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm hover:bg-[var(--content-bg)]"
                  >
                    <span className="font-display tabular text-[var(--content-ink)]">
                      {formatTicketNumber(ticket.number)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[var(--content-ink)]">
                      {ticket.title}
                    </span>
                    <PriorityBadge priority={ticket.priority} />
                    <AvatarStack users={ticket.assignees} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Plate>
      ))}
    </div>
  );
}

function KanbanCard({ ticket }: { ticket: TicketListItem }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: ticket.id,
  });

  const style = transform
    ? { transform: `translate(${transform.x}px, ${transform.y}px)` }
    : undefined;

  const number = formatTicketNumber(ticket.number);
  const titleId = `kanban-${ticket.id}`;
  // Con ratón se arrastra la tarjeta y con teclado el número: si la tarjeta fuera el botón,
  // el enlace quedaría dentro de otro control y un lector de pantalla no llegaría a él.
  const { onKeyDown, ...pointerListeners } = listeners ?? {};

  return (
    <article
      ref={setNodeRef}
      style={style}
      aria-labelledby={titleId}
      {...pointerListeners}
      className={`cursor-grab touch-none rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] p-3 shadow-[var(--content-shadow)] active:cursor-grabbing ${
        isDragging ? "z-20 opacity-90" : ""
      }`}
    >
      <div className="mb-1.5 flex items-center justify-between">
        <button
          type="button"
          {...attributes}
          onKeyDown={(event) => onKeyDown?.(event)}
          aria-label={`Mover ${number}`}
          className="rounded font-display text-xs tabular text-[var(--content-ink-dim)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-contrast)]"
        >
          {number}
        </button>
        <PriorityBadge priority={ticket.priority} />
      </div>
      <Link
        id={titleId}
        to={`/tickets/${number}`}
        onClick={(event) => event.stopPropagation()}
        className="text-sm font-medium text-[var(--content-ink)] hover:underline"
      >
        {ticket.title}
      </Link>
      {ticket.incidentLabel && (
        <p className="mt-1 flex items-center gap-1 text-xs font-medium text-amber">
          <AlertIcon className="h-3 w-3 shrink-0" />
          <span className="truncate">{ticket.incidentLabel}</span>
        </p>
      )}
      <div className="mt-2 flex items-center justify-between">
        <AreaTag area={ticket.area} />
        <SlaTimeline sla={ticket} status={ticket.status} />
      </div>
      {ticket.assignees.length > 0 && (
        <div className="mt-2">
          <AvatarStack users={ticket.assignees} />
        </div>
      )}
    </article>
  );
}

function KanbanColumn({ status, tickets }: { status: TicketStatus; tickets: TicketListItem[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });

  return (
    <section
      ref={setNodeRef}
      aria-label={TICKET_STATUS_LABEL[status]}
      className={`flex w-72 shrink-0 snap-start flex-col gap-2 rounded-2xl border p-2.5 transition-colors ${
        isOver ? "border-accent bg-accent/5" : "border-[var(--content-border)] bg-[var(--content-bg)]"
      }`}
    >
      <div className="flex items-center justify-between px-1 py-1">
        <span className="font-display text-xs font-semibold uppercase tracking-wide text-[var(--content-ink-dim)]">
          {TICKET_STATUS_LABEL[status]}
        </span>
        <span className="font-display text-xs tabular text-[var(--content-ink-dim)]">
          {tickets.length}
        </span>
      </div>
      <div className="stagger flex flex-col gap-2">
        {tickets.map((ticket) => (
          <KanbanCard key={ticket.id} ticket={ticket} />
        ))}
      </div>
    </section>
  );
}

function KanbanView({
  tickets,
  me,
  onMove,
  onTake,
  onAssign,
}: {
  tickets: TicketListItem[];
  me: MeResponse | null;
  onMove: (ticket: TicketListItem, status: TicketStatus, note?: string) => Promise<void>;
  onTake: (ticket: TicketListItem) => Promise<void>;
  onAssign: (ticket: TicketListItem, assigneeIds: string[]) => Promise<void>;
}) {
  const kanbanFade = useOverflowFade<HTMLDivElement>();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: kanbanKeyboardCoordinates }),
  );

  const [pendingResolve, setPendingResolve] = useState<TicketListItem | null>(null);
  const [pendingAssign, setPendingAssign] = useState<TicketListItem | null>(null);
  const [note, setNote] = useState("");

  function handleDragEnd(event: DragEndEvent) {
    const target = oneOf(TICKET_STATUSES, event.over?.id);

    if (!target) return;
    const ticket = tickets.find((item) => item.id === event.active.id);

    if (!ticket || ticket.status === target) return;

    // Resolver exige contar cómo se resolvió; el servidor rechaza el cambio sin
    // nota, así que se pide antes de enviarlo.
    if (target === "resolved") {
      setPendingResolve(ticket);

      return;
    }

    /*
     * Soltar en «Asignado» sin responsables es repartir: se lo queda quien arrastra, salvo supervisor
     * y administrador, a quienes se pregunta a quién (spec §7.4). Con responsables, solo cambia el estado.
     */
    if (target === "assigned" && ticket.assignees.length === 0) {
      if (me && isSupervisorOf(me, ticket.area.id)) {
        setPendingAssign(ticket);

        return;
      }

      void onTake(ticket);

      return;
    }

    void onMove(ticket, target);
  }

  return (
    <>
      <DndContext
        sensors={sensors}
        onDragEnd={handleDragEnd}
        accessibility={{
          announcements: kanbanAnnouncements(tickets),
          screenReaderInstructions: { draggable: KANBAN_INSTRUCTIONS },
        }}
      >
        <div ref={kanbanFade.ref} className={`relative flex snap-x gap-3 overflow-x-auto pb-2 ${kanbanFade.fadeClass}`}>
          {KANBAN_STATUSES.map((status) => (
            <KanbanColumn
              key={status}
              status={status}
              tickets={tickets.filter((ticket) => ticket.status === status)}
            />
          ))}
        </div>
      </DndContext>

      <Modal
        open={pendingResolve !== null}
        onClose={() => setPendingResolve(null)}
        title={`Resolver ${pendingResolve ? formatTicketNumber(pendingResolve.number) : ""}`}
        footer={
          <>
            <button
              onClick={() => setPendingResolve(null)}
              className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
            >
              Cancelar
            </button>
            <button
              onClick={() => {
                if (pendingResolve) void onMove(pendingResolve, "resolved", note.trim());
                setPendingResolve(null);
                setNote("");
              }}
              disabled={note.trim().length < 3}
              className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Marcar como resuelto
            </button>
          </>
        }
      >
        <label className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
          Nota de solución (obligatoria)
        </label>
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          placeholder="¿Cómo se resolvió el problema?"
          className="w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] p-2.5 text-sm text-[var(--content-ink)] outline-none focus:border-accent"
        />
      </Modal>

      <AssignTicketsModal
        tickets={pendingAssign ? [pendingAssign] : []}
        me={me}
        onClose={() => setPendingAssign(null)}
        onConfirm={async (assigneeIds) => {
          const ticket = pendingAssign;
          setPendingAssign(null);

          if (ticket) await onAssign(ticket, assigneeIds);
        }}
      />
    </>
  );
}

/**
 * Reparto de los tickets arrastrados o marcados: quién está disponible y cuánto lleva.
 * Todos deben ser de la misma área, y quien llama se encarga de que así sea.
 */
function AssignTicketsModal({
  tickets,
  me,
  onClose,
  onConfirm,
  onAutoAssign,
}: {
  tickets: TicketListItem[];
  me: MeResponse | null;
  onClose: () => void;
  onConfirm: (assigneeIds: string[], mode: AssignMode) => Promise<void>;
  /** Sin él no se ofrece el reparto automático (el tablero asigna de uno en uno). */
  onAutoAssign?: (plan: AutoAssignment[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<AssignMode>("add");
  const [order, setOrder] = useState<MemberOrder>("load");
  // El reparto propuesto, ticket → persona. Mientras exista, el modal es la vista previa.
  const [preview, setPreview] = useState<Record<string, string> | null>(null);
  const areaId = tickets[0]?.area.id ?? "";
  const taken = tickets.filter((ticket) => ticket.assignees.length > 0);
  const unassigned = tickets.filter((ticket) => ticket.assignees.length === 0);

  // Cada tanda empieza con la selección en blanco; es el patrón de React para
  // ajustar estado cuando cambia una prop, sin efecto de por medio.
  const key = tickets.map((ticket) => ticket.id).join(",");
  const [shownKey, setShownKey] = useState(key);

  if (key !== shownKey) {
    setShownKey(key);
    setSelected([]);
    setMode("add");
    setPreview(null);
  }

  const { data: members = [] } = useQuery({
    queryKey: areaKeys.workload(areaId),
    queryFn: () => listAreaWorkload(areaId),
    enabled: areaId !== "",
  });

  const peak = Math.max(1, ...members.map((member) => member.load));
  const ordered = sortMembers(members, order);
  const available = members.filter((member) => member.availability.state === "available");

  // Plan SaaS F2: el reparto automático es del plan Profesional en adelante.
  const autoAssignInPlan = useHasFeature("autoAssign");

  const canAutoAssign =
    autoAssignInPlan && onAutoAssign !== undefined && tickets.length > 1 && unassigned.length > 0 && available.length > 0;

  const what =
    tickets.length === 1
      ? formatTicketNumber(tickets[0]!.number)
      : `${tickets.length} tickets`;

  function proposeAutoAssignment() {
    const plan = planAutoAssignment(unassigned, members);
    setPreview(Object.fromEntries(plan.assignments.map((row) => [row.ticketId, row.assigneeId])));
  }

  if (preview) {
    return (
      <AutoAssignPreview
        tickets={unassigned}
        skipped={taken.length}
        members={members}
        plan={preview}
        onChange={(ticketId, assigneeId) => setPreview({ ...preview, [ticketId]: assigneeId })}
        onBack={() => setPreview(null)}
        onClose={onClose}
        onConfirm={() =>
          void onAutoAssign?.(
            Object.entries(preview).map(([ticketId, assigneeId]) => ({ ticketId, assigneeId })),
          )
        }
      />
    );
  }

  return (
    <Modal
      open={tickets.length > 0}
      onClose={onClose}
      title={`Asignar ${what}`}
      footer={
        <>
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Cancelar
          </button>
          {/* El atajo de siempre: el supervisor también se asigna tickets. */}
          {me &&
            members.some(
              (member) => member.id === me.id && member.availability.state === "available",
            ) && (
            <button
              onClick={() => void onConfirm([me.id], mode)}
              className="rounded-lg border border-[var(--content-border)] px-3 py-2 text-sm font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
            >
              {tickets.length === 1 ? "Asignármelo a mí" : "Asignármelos a mí"}
            </button>
          )}
          <button
            onClick={() => void onConfirm(selected, mode)}
            disabled={selected.length === 0}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Asignar
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-[var(--content-ink-dim)]">
        {tickets.length === 1
          ? `¿Quién atiende este ticket en ${tickets[0]!.area.name}?`
          : `¿Quién atiende estos ${tickets.length} tickets en ${tickets[0]?.area.name ?? ""}?`}
      </p>
      {/* Guardar responsables sustituye la lista: con tickets ya asignados se pregunta qué hacer,
          y arranca en "sumar". */}
      {taken.length > 0 && (
        <div className="mb-3 rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] p-2.5">
          <p className="mb-2 text-xs text-[var(--content-ink-dim)]">
            {taken.length === tickets.length
              ? tickets.length === 1
                ? "Este ticket ya tiene responsables."
                : "Ya tienen responsables."
              : `${taken.length} de ${tickets.length} ya tienen responsables.`}
          </p>
          <div className="flex gap-2">
            {(
              [
                { id: "add", label: "Sumar a los actuales" },
                { id: "replace", label: "Reemplazarlos" },
              ] as const
            ).map((option) => (
              <button
                key={option.id}
                onClick={() => setMode(option.id)}
                className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  mode === option.id
                    ? "bg-accent text-white"
                    : "border border-[var(--content-border)] text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {canAutoAssign && (
        <button
          type="button"
          onClick={proposeAutoAssignment}
          className="mb-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-accent/60 px-3 py-2 text-sm font-medium text-accent-ink hover:bg-accent/10"
        >
          <SparkleIcon className="h-3.5 w-3.5" />
          Repartir automáticamente{" "}
          {unassigned.length === 1 ? "el ticket sin responsable" : `los ${unassigned.length} sin responsable`}
        </button>
      )}
      {members.length > 1 && (
        <div className="mb-2 flex justify-end">
          <MemberOrderToggle value={order} onChange={setOrder} />
        </div>
      )}
      <ul className="space-y-1">
        {ordered.map((member) => {
          const away = member.availability.state === "away";

          return (
            <li key={member.id}>
              <label
                className={`flex items-center gap-3 rounded-lg px-2 py-2 ${
                  away ? "cursor-not-allowed opacity-60" : "hover:bg-[var(--content-bg)]"
                }`}
              >
                {/* Quien está ausente no recibe tickets: la API también lo rechaza. */}
                <input
                  type="checkbox"
                  disabled={away}
                  checked={!away && selected.includes(member.id)}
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
                    {/* Explica la barra: dos urgentes pesan más que cinco bajos. */}
                    {!away && member.urgentOrHigh > 0 && (
                      <span
                        className="rounded-full bg-red/10 px-1.5 py-px text-xs font-medium text-red"
                        title="Tickets abiertos de prioridad urgente o alta"
                      >
                        {member.urgentOrHigh} urg./alta
                      </span>
                    )}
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
                  <AwayTag awayUntil={member.availability.awayUntil} />
                ) : (
                  <span className="shrink-0 text-right text-xs text-[var(--content-ink-dim)]">
                    {member.openTickets} abiertos
                  </span>
                )}
              </label>
            </li>
          );
        })}
        {members.length === 0 && (
          <p className="text-sm text-[var(--content-ink-dim)]">
            No hay nadie activo en esta área.
          </p>
        )}
      </ul>
    </Modal>
  );
}

/** Nada se guarda hasta confirmar. Los tickets que ya tenían responsables no entran. */
function AutoAssignPreview({
  tickets,
  skipped,
  members,
  plan,
  onChange,
  onBack,
  onClose,
  onConfirm,
}: {
  tickets: TicketListItem[];
  skipped: number;
  members: AreaWorkloadMember[];
  plan: Record<string, string>;
  onChange: (ticketId: string, assigneeId: string) => void;
  onBack: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const available = members.filter((member) => member.availability.state === "available");

  const received = (memberId: string) =>
    tickets.filter((ticket) => plan[ticket.id] === memberId).length;

  return (
    <Modal
      open
      onClose={onClose}
      title="Reparto automático"
      wide
      footer={
        <>
          <button
            onClick={onBack}
            className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]"
          >
            Volver
          </button>
          <button
            onClick={onConfirm}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white"
          >
            Confirmar reparto
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-[var(--content-ink-dim)]">
        Cada ticket va a quien tiene menos carga en ese momento; los urgentes se reparten
        primero. Las personas ausentes no reciben ninguno.
        {skipped > 0 &&
          ` ${skipped === 1 ? "1 ticket ya tiene" : `${skipped} tickets ya tienen`} responsables y no se toca.`}
      </p>

      <ul className="mb-4 grid gap-1.5 sm:grid-cols-2">
        {sortMembers(available, "load").map((member) => {
          const count = received(member.id);

          return (
            <li
              key={member.id}
              className="flex items-center gap-2 rounded-lg bg-[var(--content-bg)] px-2.5 py-2 text-sm"
            >
              <Avatar name={member.name} src={member.avatarUrl} size="sm" />
              <span className="min-w-0 flex-1 truncate text-[var(--content-ink)]">{member.name}</span>
              <span className="shrink-0 text-xs text-[var(--content-ink-dim)] tabular">
                {member.openTickets} →{" "}
                <span className={count > 0 ? "font-semibold text-[var(--content-ink)]" : ""}>
                  {member.openTickets + count}
                </span>
                {count > 0 && <span className="text-green"> (+{count})</span>}
              </span>
            </li>
          );
        })}
      </ul>

      <ul className="divide-y divide-[var(--content-border)]">
        {tickets.map((ticket) => (
          <li key={ticket.id} className="flex flex-wrap items-center gap-2 py-2">
            <span className="font-display text-xs text-[var(--content-ink-dim)] tabular">
              {formatTicketNumber(ticket.number)}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-[var(--content-ink)]">
              {ticket.title}
            </span>
            <PriorityBadge priority={ticket.priority} />
            <select
              aria-label={`Responsable de ${formatTicketNumber(ticket.number)}`}
              value={plan[ticket.id] ?? ""}
              onChange={(event) => onChange(ticket.id, event.target.value)}
              className="rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-2 py-1 text-xs text-[var(--content-ink)]"
            >
              {available.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
