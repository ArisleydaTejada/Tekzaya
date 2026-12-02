import { formatUsd, SUBSCRIPTION_STATUSES, type PlanCode, type SubscriptionStatus } from "@tekzaya/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { getSubscriptions } from "../api";
import { Empty, ErrorBox, formatDate, INPUT, LABEL, Loading, PageTitle, Table, Td } from "../components/ui";

const STATUS_LABELS: Record<SubscriptionStatus, string> = {
  trialing: "En prueba",
  active: "Activa",
  past_due: "Pago pendiente",
  canceled: "Cancelada",
  incomplete: "Incompleta",
};

const PLAN_LABELS = { basic: "Básico", pro: "Profesional", enterprise: "Empresa" } satisfies Record<PlanCode, string>;

/** Consola → Suscripciones (plan SaaS §8.2, pantalla 4). */
export default function SubscriptionsPage() {
  const [status, setStatus] = useState("");
  const [renewingDays, setRenewingDays] = useState(0);

  const { data, isLoading, error } = useQuery({
    queryKey: ["subscriptions", status, renewingDays],
    queryFn: () => getSubscriptions(status, renewingDays),
  });

  return (
    <>
      <PageTitle title="Suscripciones" subtitle="Todas, con su estado y la próxima renovación." />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:w-2/3">
        <div>
          <label htmlFor="s-status" className={LABEL}>
            Estado
          </label>
          <select id="s-status" className={INPUT} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos</option>
            {SUBSCRIPTION_STATUSES.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="s-renewing" className={LABEL}>
            Renuevan
          </label>
          <select id="s-renewing" className={INPUT} value={renewingDays} onChange={(e) => setRenewingDays(Number(e.target.value))}>
            <option value={0}>Cuando sea</option>
            <option value={7}>En los próximos 7 días</option>
            <option value={30}>En los próximos 30 días</option>
          </select>
        </div>
      </div>
      {isLoading ? (
        <Loading label="Cargando suscripciones" />
      ) : !data ? (
        <ErrorBox error={error} />
      ) : data.length === 0 ? (
        <Empty>No hay suscripciones con esos filtros.</Empty>
      ) : (
        <Table label="Suscripciones" head={["Empresa", "Plan", "Facturación", "Estado", "Próxima renovación", "MRR"]}>
          {data.map((row) => (
            <tr key={row.tenantId}>
              <Td>
                <Link to={`/clientes/${row.tenantId}`} className="font-medium text-accent-ink hover:underline">
                  {row.name}
                </Link>
              </Td>
              <Td>{PLAN_LABELS[row.planCode]}</Td>
              <Td>{row.interval === "year" ? "Anual" : "Mensual"}</Td>
              <Td>
                {STATUS_LABELS[row.status]}
                {row.cancelAtPeriodEnd && <span className="block text-xs text-[var(--content-ink-dim)]">Cancela al final del período</span>}
              </Td>
              <Td>{formatDate(row.currentPeriodEnd)}</Td>
              <Td className="tabular">{formatUsd(row.mrr)}</Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
