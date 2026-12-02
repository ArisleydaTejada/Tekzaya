import { formatUsd, INVOICE_STATUS_LABELS, INVOICE_STATUSES, isUnpaidInvoice } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { getInvoices, messageOf, tenantActions } from "../api";
import { useCan } from "../App";
import { Empty, ErrorBox, formatDate, INPUT, LABEL, Loading, PageTitle, SECONDARY, Table, Td } from "../components/ui";

/** Consola → Facturación (plan SaaS §8.2, pantalla 6): facturas, reembolsos y pagos marcados a mano. */
export default function BillingPage() {
  const can = useCan("billing");
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("");
  const { data, isLoading, error } = useQuery({ queryKey: ["invoices", status], queryFn: () => getInvoices(status) });
  const refresh = () => queryClient.invalidateQueries();
  const markPaid = useMutation({ mutationFn: ({ tenantId, number }: { tenantId: string; number: string }) => tenantActions.markPaid(tenantId, number), onSuccess: refresh });
  const refund = useMutation({ mutationFn: ({ tenantId, number }: { tenantId: string; number: string }) => tenantActions.refund(tenantId, number), onSuccess: refresh });
  const actionError = markPaid.error ?? refund.error;

  return (
    <>
      <PageTitle title="Facturación" subtitle="Facturas de demostración de todas las empresas. No se mueve dinero real." />
      <div className="mb-4 w-full sm:w-64">
        <label htmlFor="i-status" className={LABEL}>
          Estado
        </label>
        <select id="i-status" className={INPUT} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Todas</option>
          {INVOICE_STATUSES.map((value) => (
            <option key={value} value={value}>
              {INVOICE_STATUS_LABELS[value]}
            </option>
          ))}
        </select>
      </div>
      {actionError && (
        <p role="alert" className="mb-3 text-sm text-red">
          {messageOf(actionError)}
        </p>
      )}
      {isLoading ? (
        <Loading label="Cargando facturas" />
      ) : !data ? (
        <ErrorBox error={error} />
      ) : data.length === 0 ? (
        <Empty>No hay facturas con ese estado.</Empty>
      ) : (
        <Table label="Facturas" head={["Empresa", "Número", "Fecha", "Concepto", "Total", "Estado", ""]}>
          {data.map((invoice) => (
            <tr key={`${invoice.tenantId}-${invoice.number}`}>
              <Td>
                <Link to={`/clientes/${invoice.tenantId}`} className="font-medium text-accent-ink hover:underline">
                  {invoice.tenantName}
                </Link>
              </Td>
              <Td className="tabular">{invoice.number}</Td>
              <Td className="whitespace-nowrap">{formatDate(invoice.issuedAt)}</Td>
              <Td className="max-w-[280px] truncate">{invoice.lines[0]?.description ?? "—"}</Td>
              <Td className="tabular">{formatUsd(invoice.total)}</Td>
              <Td>{INVOICE_STATUS_LABELS[invoice.status]}</Td>
              <Td className="text-right">
                {can && isUnpaidInvoice(invoice.status) && (
                  <button type="button" className={SECONDARY} disabled={markPaid.isPending} onClick={() => markPaid.mutate({ tenantId: invoice.tenantId, number: invoice.number })}>
                    Marcar como pagada
                  </button>
                )}
                {can && invoice.status === "paid" && invoice.total > 0 && (
                  <button type="button" className={SECONDARY} disabled={refund.isPending} onClick={() => refund.mutate({ tenantId: invoice.tenantId, number: invoice.number })}>
                    Reembolsar
                  </button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
