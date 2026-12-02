import { formatCount, formatUsd, PLAN_CODES, TENANT_STATUSES } from "@tekzaya/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { getTenants, tenantsCsvUrl, type TenantFilters } from "../api";
import { Empty, ErrorBox, formatDate, Health, INPUT, LABEL, Loading, PageTitle, SECONDARY, StatusBadge, Table, Td, TENANT_STATUS_LABELS } from "../components/ui";

const PLAN_LABELS: Record<(typeof PLAN_CODES)[number], string> = { basic: "Básico", pro: "Profesional", enterprise: "Empresa" };

/** Consola → Clientes (plan SaaS §8.2, pantalla 2): búsqueda, filtros y CSV. */
export default function TenantsPage() {
  const [filters, setFilters] = useState<TenantFilters>({});
  const { data, isLoading, error } = useQuery({ queryKey: ["tenants", filters], queryFn: () => getTenants(filters) });
  const set = (key: keyof TenantFilters, value: string) => setFilters((prev) => ({ ...prev, [key]: value || undefined }));

  return (
    <>
      <PageTitle
        title="Clientes"
        subtitle="Todas las empresas de la plataforma. La salud combina uso, tendencia, pagos y límites."
        actions={
          <a href={tenantsCsvUrl(filters)} className={SECONDARY}>
            Exportar CSV
          </a>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="f-q" className={LABEL}>
            Buscar
          </label>
          <input id="f-q" type="search" placeholder="Nombre o subdominio" className={INPUT} value={filters.q ?? ""} onChange={(e) => set("q", e.target.value)} />
        </div>
        <div>
          <label htmlFor="f-plan" className={LABEL}>
            Plan
          </label>
          <select id="f-plan" className={INPUT} value={filters.plan ?? ""} onChange={(e) => set("plan", e.target.value)}>
            <option value="">Todos</option>
            {PLAN_CODES.map((code) => (
              <option key={code} value={code}>
                {PLAN_LABELS[code]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="f-status" className={LABEL}>
            Estado
          </label>
          <select id="f-status" className={INPUT} value={filters.status ?? ""} onChange={(e) => set("status", e.target.value)}>
            <option value="">Todos</option>
            {TENANT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {TENANT_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="f-since" className={LABEL}>
            Alta desde
          </label>
          <input id="f-since" type="date" className={INPUT} value={filters.since ?? ""} onChange={(e) => set("since", e.target.value)} />
        </div>
      </div>

      {isLoading ? (
        <Loading label="Cargando clientes" />
      ) : !data ? (
        <ErrorBox error={error} />
      ) : data.length === 0 ? (
        <Empty>Ninguna empresa coincide con los filtros.</Empty>
      ) : (
        <Table
          label="Clientes"
          head={["Empresa", "Plan", "Estado", "Técnicos", "Solicitantes", "Activos", "MRR", "Alta", "Último acceso", "Salud"]}
        >
          {data.map((row) => (
            <tr key={row.id} className="hover:bg-[var(--content-bg)]">
              <Td>
                <Link to={`/clientes/${row.id}`} className="font-medium text-accent-ink hover:underline">
                  {row.name}
                </Link>
                <span className="block text-xs text-[var(--content-ink-dim)]">{row.slug}</span>
              </Td>
              <Td>{row.planName}</Td>
              <Td>
                <StatusBadge status={row.status} />
              </Td>
              <Td className="tabular">
                {formatCount(row.agents)}
                <span className="text-[var(--content-ink-dim)]"> / {row.agentLimit === null ? "∞" : formatCount(row.agentLimit)}</span>
              </Td>
              <Td className="tabular">{formatCount(row.requesters)}</Td>
              <Td className="tabular">{formatCount(row.assets)}</Td>
              <Td className="tabular">{formatUsd(row.mrr)}</Td>
              <Td className="whitespace-nowrap">{formatDate(row.createdAt)}</Td>
              <Td className="whitespace-nowrap">{formatDate(row.lastActivityAt)}</Td>
              <Td>
                <Health level={row.health} reasons={row.healthReasons} />
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
