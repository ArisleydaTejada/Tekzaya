import {
  formatMoney,
  formatWorkOrderNumber,
  REPLACEMENT_REASON_LABEL,
  type AssetView,
  type RepairEstimateMiss,
  type WorkOrderDetail,
} from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { aiKeys, estimateRepair, getAiStatus, getCachedRepairEstimate, getReplacementAdvice } from "../api/ai";
import { formatWhen } from "../lib/format";
import { SparkleIcon } from "./icons";
import { Plate } from "./Plate";

/**
 * Tarjetas de IA del módulo 2 (plan A7). La IA no inventa cifras: salen del historial y enlazan
 * a órdenes reales. Sin clave o con la función apagada, no se montan.
 */

function useAi() {
  return useQuery({ queryKey: aiKeys.status, queryFn: getAiStatus, staleTime: 60_000 }).data;
}

function AiLabel({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 font-display text-xs font-semibold uppercase tracking-wide text-accent-ink">
      <SparkleIcon aria-hidden="true" /> {children}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-xs text-[var(--content-ink-dim)]">{label}</dt>
      <dd className="text-right font-display text-sm font-semibold tabular text-[var(--content-ink)]">{children}</dd>
    </div>
  );
}

function formatAge(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;

  const parts = [
    years ? `${years} ${years === 1 ? "año" : "años"}` : "",
    rest || !years ? `${rest} ${rest === 1 ? "mes" : "meses"}` : "",
  ].filter(Boolean);

  return parts.join(" y ");
}

// ¿Reparar o reemplazar?

/**
 * Se pide con un botón para no evaluar cada equipo que alguien mira. Si no es candidato,
 * el servidor no llama a la IA; la respuesta queda unos minutos en caché.
 */
export function ReplacementAdviceCard({ asset }: { asset: Pick<AssetView, "id" | "status" | "permissions"> }) {
  const ai = useAi();
  const [asked, setAsked] = useState(false);
  const enabled = Boolean(ai?.configured && ai.enabled.replacementAdvice);
  const shown = enabled && asset.status !== "retired" && asset.permissions.viewDetails;

  const { data: advice, isFetching, isError, error, refetch } = useQuery({
    queryKey: aiKeys.replacement(asset.id),
    queryFn: () => getReplacementAdvice(asset.id),
    enabled: shown && asked,
    staleTime: 5 * 60_000,
  });

  if (!shown) return null;

  if (advice === undefined) {
    return (
      <Plate className="p-4 text-sm">
        <AiLabel>Sugerencia de IA</AiLabel>
        <h2 className="mt-1 font-display text-sm font-semibold text-[var(--content-ink)]">
          ¿Reparar o reemplazar?
        </h2>
        <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
          Revisa sus fallas y lo gastado en reparaciones frente al precio de compra.
        </p>
        <button
          onClick={() => (asked ? void refetch() : setAsked(true))}
          disabled={isFetching}
          className="mt-3 flex items-center gap-1.5 rounded-lg border border-[var(--content-border)] bg-[var(--content-surface)] px-3 py-2 text-xs font-medium text-accent-ink hover:bg-[var(--content-bg)] disabled:opacity-60"
        >
          <SparkleIcon className={isFetching ? "animate-pulse" : ""} aria-hidden="true" />
          {isFetching ? "Evaluando…" : "Evaluar con IA"}
        </button>
        {isError && (
          <p role="alert" className="mt-2 text-xs text-red">
            {error instanceof Error ? error.message : "No se pudo evaluar."}
          </p>
        )}
      </Plate>
    );
  }

  if (advice === null) {
    return (
      <Plate className="p-4 text-sm">
        <AiLabel>Sugerencia de IA</AiLabel>
        <h2 className="mt-1 font-display text-sm font-semibold text-[var(--content-ink)]">
          ¿Reparar o reemplazar?
        </h2>
        <p className="mt-1 text-[var(--content-ink)]">
          Por ahora conviene seguir reparándolo: no tiene fallas repetidas ni reparaciones que sumen la mitad de
          lo que costó. Con esos números no hizo falta consultar a la IA.
        </p>
      </Plate>
    );
  }

  const money = (cents: number) => formatMoney(cents, advice.currency);

  return (
    <Plate className="p-4 text-sm">
      <AiLabel>Sugerencia de IA</AiLabel>
      <h2 className="mt-1 font-display text-sm font-semibold text-[var(--content-ink)]">
        ¿Reparar o reemplazar?
      </h2>
      <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Por qué es candidato">
        {advice.reasons.map((reason) => (
          <li key={reason} className="rounded-full border border-amber/50 bg-amber/10 px-2 py-0.5 text-xs font-semibold text-[var(--content-ink)]">
            {REPLACEMENT_REASON_LABEL[reason]}
          </li>
        ))}
      </ul>

      <dl className="mt-3 divide-y divide-[var(--content-border)] border-y border-[var(--content-border)]">
        <Row label={`Fallas en ${advice.windowDays} días`}>
          {advice.failuresInWindow}
          <span className="ml-1 text-xs font-normal text-[var(--content-ink-dim)]">(aviso desde {advice.failureThreshold})</span>
        </Row>
        <Row label="Fallas en total">{advice.failuresTotal}</Row>
        <Row label="Gastado en reparaciones">
          {money(advice.repairCost)}
          {advice.repairShare !== null && (
            <span className="ml-1 text-xs font-normal text-[var(--content-ink-dim)]">
              ({Math.round(advice.repairShare * 100)} % de la compra)
            </span>
          )}
        </Row>
        <Row label="Precio de compra">{advice.purchaseCost !== null ? money(advice.purchaseCost) : "—"}</Row>
        {advice.ageMonths !== null && <Row label="Antigüedad">{formatAge(advice.ageMonths)}</Row>}
      </dl>

      <p className="mt-3 leading-relaxed text-[var(--content-ink)]">
        {advice.explanation ?? (
          <span className="text-[var(--content-ink-dim)]">La IA no devolvió una explicación; los números de arriba son del historial del equipo.</span>
        )}
      </p>
      <p className="mt-2 text-xs text-[var(--content-ink-dim)]">
        Las cifras salen del historial del equipo; la IA solo redacta la explicación.
      </p>
    </Plate>
  );
}

// Estimación del costo

const MISS_TEXT: Record<RepairEstimateMiss, string> = {
  not_enough_history: "Todavía no hay suficientes reparaciones de este tipo de equipo para estimar.",
  not_enough_similar: "Hay menos de tres reparaciones parecidas a esta falla: no se estima con tan pocos casos.",
  no_answer: "La IA no contestó. Inténtalo de nuevo en un momento.",
};

/**
 * El rango sale de reparaciones pasadas parecidas, cada una enlazada a su orden.
 * Se pide con un botón: gasta cuota y no siempre hace falta. La que ya se pidió
 * la guarda la API un día, y al abrir la orden se muestra sin volver a pedirla.
 */
export function RepairEstimateCard({ order }: { order: WorkOrderDetail }) {
  const ai = useAi();
  const queryClient = useQueryClient();
  const open = order.status !== "completed" && order.status !== "cancelled";
  const enabled = Boolean(ai?.configured && ai.enabled.repairEstimate && order.type === "corrective" && open);

  // Leer la guardada no llama a la IA: no gasta cuota.
  const saved = useQuery({
    queryKey: aiKeys.estimate(order.id),
    queryFn: () => getCachedRepairEstimate(order.id),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const estimate = useMutation({
    mutationFn: () => estimateRepair(order.id),
    onSuccess: (data) => queryClient.setQueryData(aiKeys.estimate(order.id), data),
  });

  if (!enabled) return null;

  const result = estimate.data ?? saved.data ?? undefined;
  const money = (cents: number) => formatMoney(cents, result?.estimate?.currency ?? order.currency);

  return (
    <Plate className="p-4 text-sm">
      <AiLabel>Estimación con IA</AiLabel>
      <h2 className="mt-1 font-display text-sm font-semibold text-[var(--content-ink)]">
        ¿Cuánto suele costar?
      </h2>

      {!result ? (
        <>
          <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
            Busca reparaciones parecidas ya terminadas y calcula el rango de lo que costaron.
          </p>
          <button
            onClick={() => estimate.mutate()}
            disabled={estimate.isPending}
            className="mt-3 flex items-center gap-1.5 rounded-lg border border-[var(--content-border)] bg-[var(--content-surface)] px-3 py-2 text-xs font-medium text-accent-ink hover:bg-[var(--content-bg)] disabled:opacity-60"
          >
            <SparkleIcon className={estimate.isPending ? "animate-pulse" : ""} aria-hidden="true" />
            {estimate.isPending ? "Buscando casos parecidos…" : "Estimar costo"}
          </button>
          {estimate.isError && (
            <p role="alert" className="mt-2 text-xs text-red">
              {estimate.error instanceof Error ? estimate.error.message : "No se pudo estimar."}
            </p>
          )}
        </>
      ) : result.estimate ? (
        <>
          <p className="mt-2 font-display text-xl font-semibold tabular text-[var(--content-ink)]">
            {money(result.estimate.low)} – {money(result.estimate.high)}
          </p>
          <p className="text-xs text-[var(--content-ink-dim)]">
            Mediana <span className="font-semibold tabular text-[var(--content-ink)]">{money(result.estimate.median)}</span>
            {" · "}la mitad central de {result.estimate.cases.length} reparaciones parecidas, de {result.estimate.poolSize} revisadas.
          </p>
          <ul className="mt-3 divide-y divide-[var(--content-border)] border-t border-[var(--content-border)]" aria-label="Reparaciones parecidas">
            {result.estimate.cases.map((item) => (
              <li key={item.id} className="flex items-baseline justify-between gap-2 py-1.5">
                <span className="min-w-0">
                  <Link to={`/ordenes/${formatWorkOrderNumber(item.number)}`} className="block truncate text-accent-ink hover:underline">
                    <span className="font-display tabular">{formatWorkOrderNumber(item.number)}</span> · {item.title}
                  </Link>
                  <span className="block truncate text-xs text-[var(--content-ink-dim)]">
                    {item.assetName} · {formatWhen(item.completedAt)}
                  </span>
                </span>
                <span className="shrink-0 tabular text-[var(--content-ink)]">{money(item.cost)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-[var(--content-ink-dim)]">
            La IA solo eligió qué reparaciones se parecen; el rango es lo que costaron de verdad.
          </p>
        </>
      ) : (
        <>
          <p className="mt-2 text-xs text-[var(--content-ink-dim)]">{MISS_TEXT[result.reason ?? "no_answer"]}</p>
          {result.reason === "no_answer" && (
            <button onClick={() => estimate.mutate()} disabled={estimate.isPending} className="mt-2 text-xs font-medium text-accent-ink hover:underline">
              Reintentar
            </button>
          )}
        </>
      )}
    </Plate>
  );
}
