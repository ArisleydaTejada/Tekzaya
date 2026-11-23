import { formatCount, GB } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearHistory, generateHistory, getSystem, messageOf, takeSnapshot } from "../api";
import { useCan } from "../App";
import { Card, DANGER, ErrorBox, formatDate, formatDateTime, Loading, PageTitle, SECONDARY, Table, Td } from "../components/ui";

const JOB_LABELS = new Map<string, string>(Object.entries({
  sla: "SLA (cada 10 min)",
  "ciclo-de-vida": "Ciclo de vida de los tickets",
  disponibilidad: "Vuelta de ausencias",
  preventivos: "Preventivos",
  "alertas-de-equipos": "Alertas de equipos",
  facturacion: "Facturación",
  "instantaneas-de-uso": "Instantáneas de uso (de noche)",
}));

/** Consola → Sistema (plan SaaS §8.2, pantalla 8). */
export default function SystemPage() {
  const canSnapshot = useCan("operators");
  const canDemo = useCan("demo");
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["system"], queryFn: getSystem });
  const refresh = () => queryClient.invalidateQueries();
  const snapshot = useMutation({ mutationFn: takeSnapshot, onSuccess: refresh });
  const history = useMutation({ mutationFn: generateHistory, onSuccess: refresh });
  const clear = useMutation({ mutationFn: clearHistory, onSuccess: refresh });
  const actionError = snapshot.error ?? history.error ?? clear.error;

  if (isLoading) return <Loading label="Cargando el sistema" />;

  if (!data) return <ErrorBox error={error} />;

  return (
    <>
      <PageTitle title="Sistema" subtitle="Trabajos programados, uso total y datos de la demostración." />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Empresas" value={formatCount(data.tenants)} />
        <Stat label="Acciones de IA este mes" value={formatCount(data.aiActionsThisMonth)} />
        <Stat label="Adjuntos en disco" value={`${formatCount(Math.round((data.storageBytes / GB) * 100) / 100)} GB`} />
        <Stat label="Última instantánea de uso" value={formatDate(data.lastSnapshotDay)} />
      </div>
      <Card title="Trabajos programados">
        <Table label="Trabajos programados" head={["Trabajo", "Última pasada", "Resultado", "Empresas con error"]}>
          {data.jobs.map((job) => (
            <tr key={job.name}>
              <Td>{JOB_LABELS.get(job.name) ?? job.name}</Td>
              <Td className="whitespace-nowrap">{formatDateTime(job.lastRunAt)}</Td>
              <Td>{job.ok === null ? "Sin pasadas" : job.ok ? "Bien" : "Con errores"}</Td>
              <Td className="text-xs">{job.errors.length ? job.errors.join(" · ") : "—"}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <div className="mt-4 flex flex-wrap gap-2">
        {canSnapshot && (
          <button type="button" className={SECONDARY} disabled={snapshot.isPending} onClick={() => snapshot.mutate()}>
            {snapshot.isPending ? "Tomando…" : "Tomar las instantáneas de uso ahora"}
          </button>
        )}
        {canDemo && (
          <>
            <button type="button" className={SECONDARY} disabled={history.isPending} onClick={() => history.mutate()}>
              {history.isPending ? "Generando…" : "Generar historial de demostración"}
            </button>
            <button type="button" className={DANGER} disabled={clear.isPending} onClick={() => clear.mutate()}>
              Borrar las empresas de ejemplo
            </button>
          </>
        )}
      </div>
      <p role="status" className="mt-2 min-h-4 text-sm text-[var(--content-ink)]">
        {history.data && `Historial generado: ${history.data.tenants} empresas y ${history.data.events} eventos. `}
        {clear.data && `${clear.data.removed} empresas de ejemplo borradas. `}
        {snapshot.isSuccess && "Instantáneas al día."}
      </p>
      {actionError && <p role="alert" className="text-sm text-red">{messageOf(actionError)}</p>}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] px-4 py-3">
      <p className="text-xs text-[var(--content-ink-dim)]">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold tabular text-[var(--content-ink)]">{value}</p>
    </div>
  );
}
