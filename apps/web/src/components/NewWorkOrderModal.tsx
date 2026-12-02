import {
  formatAssetNumber,
  WORK_ORDER_TYPE_LABEL,
  WORK_ORDER_TYPES,
  type AssetDetail,
  type WorkOrderDetail,
  type WorkOrderType,
} from "@tekzaya/shared";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { Link } from "react-router-dom";
import { assetKeys, listAssets } from "../api/assets";
import { createWorkOrder } from "../api/workOrders";
import { useOnOpen } from "../lib/useOnOpen";
import { Modal } from "./Modal";

const inputClass =
  "w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent";

const labelClass = "mb-1 block text-xs font-medium text-[var(--content-ink-dim)]";

/**
 * OT que no nace de un ticket (plan A3). "¿Queda fuera de servicio?" no trae respuesta marcada:
 * de ella depende el tiempo de parada. Sin `asset` (desde la lista de órdenes) se elige el
 * equipo entre los que mantiene el área de quien la abre.
 */
export function NewWorkOrderModal({
  open,
  asset,
  onClose,
  onCreated,
}: {
  open: boolean;
  asset?: Pick<AssetDetail, "id" | "number">;
  onClose: () => void;
  onCreated: (order: WorkOrderDetail) => void;
}) {
  const [type, setType] = useState<WorkOrderType>("corrective");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [outOfService, setOutOfService] = useState<boolean | null>(null);
  const [scheduledFor, setScheduledFor] = useState("");
  const [checklist, setChecklist] = useState("");
  const [picked, setPicked] = useState<{ id: string; number: number; name: string } | null>(null);
  const [assetSearch, setAssetSearch] = useState("");
  const q = useDeferredValue(assetSearch.trim());
  const target = asset ?? picked;

  const { data: options } = useQuery({
    queryKey: assetKeys.list({ q: q || undefined, limit: 20 }),
    queryFn: () => listAssets({ q: q || undefined, limit: 20 }),
    enabled: open && !asset,
    placeholderData: keepPreviousData,
  });
  const candidates = (options?.items ?? []).filter((item) => item.permissions.createWorkOrder && item.status !== "retired");

  useOnOpen(open, () => {
    setPicked(null);
    setAssetSearch("");
    setType("corrective");
    setTitle("");
    setDescription("");
    setOutOfService(null);
    setScheduledFor("");
    setChecklist("");
  });

  const create = useMutation({
    mutationFn: () =>
      createWorkOrder({
        assetId: target!.id,
        type,
        title: title.trim(),
        description: description.trim() || undefined,
        outOfService: outOfService!,
        scheduledFor: type === "preventive" && scheduledFor ? scheduledFor : undefined,
        checklist: checklist
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      }),
    onSuccess: onCreated,
  });

  const valid = Boolean(target) && title.trim().length >= 5 && outOfService !== null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={target ? `Nueva orden para ${formatAssetNumber(target.number)}` : "Nueva orden de trabajo"}
      wide
      footer={
        <>
          <button onClick={onClose} className="rounded-lg px-3 py-2 text-sm text-[var(--content-ink-dim)] hover:bg-[var(--content-bg)]">
            Cancelar
          </button>
          <button
            onClick={() => create.mutate()}
            disabled={!valid || create.isPending}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {create.isPending ? "Abriendo…" : "Abrir orden"}
          </button>
        </>
      }
    >
      {create.error && (
        <p role="alert" className="mb-3 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-red">
          {create.error.message}
        </p>
      )}
      <div className="space-y-3">
        {!asset && (
          <div>
            <label htmlFor="new-order-asset" className={labelClass}>
              Equipo
            </label>
            {picked ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--content-border)] px-3 py-2 text-sm text-[var(--content-ink)]">
                <span className="min-w-0 truncate">
                  <span className="tabular text-[var(--content-ink-dim)]">{formatAssetNumber(picked.number)}</span> · {picked.name}
                </span>
                <button type="button" onClick={() => setPicked(null)} className="shrink-0 text-xs font-medium text-accent-ink hover:underline">
                  Cambiar
                </button>
              </div>
            ) : (
              <>
                <input
                  id="new-order-asset"
                  value={assetSearch}
                  onChange={(event) => setAssetSearch(event.target.value)}
                  placeholder="Busca por número, nombre o serie…"
                  className={inputClass}
                  autoComplete="off"
                />
                <ul className="mt-1.5 max-h-44 overflow-y-auto rounded-lg border border-[var(--content-border)]" aria-label="Equipos">
                  {candidates.length === 0 && (
                    <li className="px-3 py-2 text-sm text-[var(--content-ink-dim)]">
                      {options ? "No hay equipos de tu área con ese criterio." : "Buscando…"}
                    </li>
                  )}
                  {candidates.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => setPicked({ id: item.id, number: item.number, name: item.name })}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
                      >
                        <span className="tabular text-[var(--content-ink-dim)]">{formatAssetNumber(item.number)}</span>
                        <span className="min-w-0 truncate">{item.name}</span>
                        {item.location && <span className="ml-auto shrink-0 text-xs text-[var(--content-ink-dim)]">{item.location}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        <fieldset>
          <legend className={labelClass}>Tipo</legend>
          <div className="flex gap-4">
            {WORK_ORDER_TYPES.map((option) => (
              <label key={option} className="flex items-center gap-2 text-sm text-[var(--content-ink)]">
                <input type="radio" name="work-order-type" checked={type === option} onChange={() => setType(option)} className="h-4 w-4 accent-[var(--accent)]" />
                {WORK_ORDER_TYPE_LABEL[option]}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
            {type === "corrective" ? (
              "Una avería: queda como falla en la historia del equipo."
            ) : (
              <>
                Un mantenimiento de una sola vez: no cuenta como falla. Si se repite cada cierto tiempo, crea un{" "}
                <Link to="/preventivos" onClick={onClose} className="font-medium text-accent-ink hover:underline">
                  plan en Preventivos
                </Link>{" "}
                y las órdenes se abrirán solas.
              </>
            )}
          </p>
        </fieldset>
        <label className="block">
          <span className={labelClass}>Título</span>
          <input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Descripción (opcional)</span>
          <textarea value={description} rows={3} onChange={(event) => setDescription(event.target.value)} className={inputClass} />
        </label>
        {type === "preventive" && (
          <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
            <label className="block">
              <span className={labelClass}>Fecha programada</span>
              <input type="date" value={scheduledFor} onChange={(event) => setScheduledFor(event.target.value)} className={inputClass} />
            </label>
            <label className="block">
              <span className={labelClass}>Lista de verificación (una tarea por línea)</span>
              <textarea value={checklist} rows={3} onChange={(event) => setChecklist(event.target.value)} className={inputClass} />
            </label>
          </div>
        )}
        <fieldset>
          <legend className={labelClass}>¿El equipo queda fuera de servicio?</legend>
          <div className="flex gap-4">
            {[
              { value: true, label: "Sí, deja de usarse" },
              { value: false, label: "No, sigue funcionando" },
            ].map((option) => (
              <label key={String(option.value)} className="flex items-center gap-2 text-sm text-[var(--content-ink)]">
                <input
                  type="radio"
                  name="out-of-service"
                  checked={outOfService === option.value}
                  onChange={() => setOutOfService(option.value)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}
