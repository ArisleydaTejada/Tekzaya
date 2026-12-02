import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { getAudit } from "../api";
import { Empty, ErrorBox, formatDateTime, INPUT, LABEL, Loading, PageTitle, Table, Td } from "../components/ui";

const ACTION_GROUPS = [
  { value: "", label: "Todas" },
  { value: "tenant.", label: "Clientes" },
  { value: "tenant.impersonated", label: "Suplantaciones" },
  { value: "invoice.", label: "Facturas" },
  { value: "plan.", label: "Planes" },
  { value: "operator.", label: "Operadores" },
  { value: "demo.", label: "Demostración" },
  { value: "system.", label: "Sistema" },
];

/** Consola → Auditoría (plan SaaS §8.2, pantalla 7): lo que hizo cada operador. */
export default function AuditPage() {
  const [operator, setOperator] = useState("");
  const [action, setAction] = useState("");
  const [tenant, setTenant] = useState("");
  const filters = { operator: operator.trim() || undefined, action: action || undefined, tenant: tenant.trim() || undefined };
  const { data, isLoading, error } = useQuery({ queryKey: ["audit", filters], queryFn: () => getAudit(filters) });

  return (
    <>
      <PageTitle title="Auditoría" subtitle="Cada acción de un operador que cambia algo. Solo crece: no se edita ni se borra." />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="a-operator" className={LABEL}>
            Operador (correo)
          </label>
          <input id="a-operator" className={INPUT} value={operator} onChange={(e) => setOperator(e.target.value)} />
        </div>
        <div>
          <label htmlFor="a-action" className={LABEL}>
            Acción
          </label>
          <select id="a-action" className={INPUT} value={action} onChange={(e) => setAction(e.target.value)}>
            {ACTION_GROUPS.map((group) => (
              <option key={group.value} value={group.value}>
                {group.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="a-tenant" className={LABEL}>
            Empresa (subdominio)
          </label>
          <input id="a-tenant" className={INPUT} value={tenant} onChange={(e) => setTenant(e.target.value)} />
        </div>
      </div>
      {isLoading ? (
        <Loading label="Cargando la auditoría" />
      ) : !data ? (
        <ErrorBox error={error} />
      ) : data.length === 0 ? (
        <Empty>Sin acciones con esos filtros.</Empty>
      ) : (
        <Table label="Auditoría" head={["Fecha", "Operador", "Acción", "Empresa", "Detalle"]}>
          {data.map((entry) => (
            <tr key={entry.id}>
              <Td className="whitespace-nowrap">{formatDateTime(entry.at)}</Td>
              <Td>{entry.operator}</Td>
              <Td className="font-mono text-xs">{entry.action}</Td>
              <Td>{entry.tenant ?? "—"}</Td>
              <Td className="text-xs">{entry.detail}</Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
