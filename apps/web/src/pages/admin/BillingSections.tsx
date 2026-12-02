import {
  CARD_BRAND_LABELS,
  formatUsd,
  DAY_MS,
  EARLY_RENEWAL_DAYS,
  INVOICE_STATUS_LABELS,
  isUnpaidInvoice,
  PLAN_CATALOG,
  type BillingAccount,
  type InvoiceView,
  type SavedCard,
} from "@tekzaya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  cancelSubscription,
  demoControls,
  invoicePdfUrl,
  resumeSubscription,
  setAutoRenew,
  type DemoResult,
} from "../../api/billing";
import { ME_QUERY_KEY } from "../../auth/AuthContext";
import { payInvoicePath, RENEW_PATH } from "../../auth/plan";
import { ActionButton } from "../../components/ActionButton";
import { INPUT_CLASS } from "../../components/AuthCard";
import { AlertIcon, CardIcon, ClockIcon, DownloadIcon } from "../../components/icons";
import { notify } from "../../lib/notify";

/**
 * Plan y facturación con el cobro simulado (plan SaaS F4): el pago pendiente, la
 * suscripción con su tarjeta, las facturas de demostración y los controles para
 * enseñar el ciclo completo sin esperar días.
 */

const dateFormat = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric" });

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));

/** La marca llega como texto libre de la API: se busca sin suponer que es conocida. */
const BRAND_LABELS: Readonly<Record<string, string>> = CARD_BRAND_LABELS;

export function cardLabel(card: SavedCard): string {
  return `${BRAND_LABELS[card.brand] ?? card.brand} •••• ${card.last4}`;
}

const SECTION = "rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5";

const PRIMARY =
  "inline-flex items-center justify-center rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dim disabled:cursor-not-allowed disabled:opacity-60";

/** Lo que el administrador tiene que resolver: una factura impaga o una prueba que terminó. */
export function PendingPayment({ account }: { account: BillingAccount }) {
  const failed = account.invoices.find((invoice) => isUnpaidInvoice(invoice.status));
  const { state, subscription } = account;

  if (failed) {
    const consequence =
      state.phase === "suspended"
        ? "El acceso de tu empresa está suspendido: solo los administradores entran. Al pagar, todo vuelve a funcionar al momento."
        : state.phase === "read_only"
          ? `Tu empresa está en solo lectura: se puede ver y exportar, pero no crear. Si no se paga, el acceso se suspende el ${formatDate(state.suspendAt!)}.`
          : state.readOnlyAt
            ? `Todo sigue funcionando hasta el ${formatDate(state.readOnlyAt)}; después la cuenta queda en solo lectura.`
            : "";

    return (
      <section role="alert" className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-red/40 bg-red/10 p-5">
        <div className="flex gap-3">
          <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-red" aria-hidden="true" />
          <div>
            <h2 className="font-display text-base font-semibold text-[var(--content-ink)]">
              {failed.status === "open"
                ? `Tu suscripción venció: la factura ${failed.number} por ${formatUsd(failed.total)} está pendiente`
                : `La factura ${failed.number} por ${formatUsd(failed.total)} no se pudo cobrar`}
            </h2>
            <p className="mt-1 text-sm text-[var(--content-ink)]">
              {failed.failureReason ? `${failed.failureReason}. ` : ""}
              {failed.status === "open" ? "El pago automático está desactivado. " : ""}
              {consequence}
            </p>
          </div>
        </div>
        <Link to={payInvoicePath(failed.number)} className={PRIMARY}>
          Pagar ahora
        </Link>
      </section>
    );
  }

  if (state.tenantStatus === "past_due" || state.tenantStatus === "suspended") {
    return (
      <section role="alert" className="flex gap-3 rounded-2xl border border-red/40 bg-red/10 p-5">
        <AlertIcon className="mt-0.5 h-5 w-5 shrink-0 text-red" aria-hidden="true" />
        <div>
          <h2 className="font-display text-base font-semibold text-[var(--content-ink)]">Tu prueba gratis terminó</h2>
          <p className="mt-1 text-sm text-[var(--content-ink)]">
            Elige un plan más abajo para seguir usando Tekzaya.
            {state.phase === "grace" && state.readOnlyAt && ` Hasta el ${formatDate(state.readOnlyAt)} todo sigue igual.`}
            {state.phase === "read_only" && " Mientras tanto, la cuenta está en solo lectura."}
            {state.phase === "suspended" && " Mientras tanto, solo los administradores pueden entrar."}
          </p>
        </div>
      </section>
    );
  }

  if (subscription?.status === "trialing" && subscription.trialEndsAt) {
    return (
      <section role="status" className="flex gap-3 rounded-2xl border border-accent/30 bg-accent/10 p-5">
        <ClockIcon className="mt-0.5 h-5 w-5 shrink-0 text-accent-ink" aria-hidden="true" />
        <p className="text-sm text-[var(--content-ink)]">
          Estás en la prueba gratis del plan {PLAN_CATALOG.find((plan) => plan.code === subscription.planCode)?.name ?? ""} hasta el <strong>{formatDate(subscription.trialEndsAt)}</strong>.
          Elige un plan cuando quieras: la prueba no pide tarjeta.
        </p>
      </section>
    );
  }

  return null;
}

/** Días de calendario entre el reloj de facturación y el vencimiento; 0 es hoy. */
function daysUntil(iso: string, nowIso: string): number {
  const startOfDay = (value: string) => {
    const date = new Date(value);

    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  };

  return Math.round((startOfDay(iso) - startOfDay(nowIso)) / DAY_MS);
}

function dueLabel(days: number): string {
  if (days <= 0) return "Hoy";

  if (days === 1) return "Mañana";

  return `En ${days} días`;
}

/** Tarjeta guardada, saldo a favor, pago automático, renovar por adelantado y cancelar o reactivar. */
export function SubscriptionSection({ account }: { account: BillingAccount }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sub = account.subscription;

  const onDone = (message: string) => {
    setConfirming(false);
    setError(null);
    notify(message, CardIcon);
    void queryClient.invalidateQueries({ queryKey: ["billing"] });
  };

  const cancel = useMutation({
    mutationFn: cancelSubscription,
    onSuccess: () => onDone("Tu suscripción terminará al final del período"),
    onError: (cause) => setError(cause.message),
  });

  const resume = useMutation({
    mutationFn: resumeSubscription,
    onSuccess: () => onDone("Tu suscripción sigue activa"),
    onError: (cause) => setError(cause.message),
  });

  const autoRenew = useMutation({
    mutationFn: (value: boolean) => setAutoRenew({ autoRenew: value }),
    onSuccess: (data, value) => {
      setError(null);
      queryClient.setQueryData(["billing", "account"], data);
      notify(value ? "Pago automático activado" : "Pago automático desactivado: tendrás que pagar cada período", CardIcon);
    },
    onError: (cause) => setError(cause.message),
  });

  if (!sub || sub.status !== "active") return null;

  const renewal = sub.renewal;
  const dueIn = sub.currentPeriodEnd ? daysUntil(sub.currentPeriodEnd, account.state.now) : null;

  return (
    <section aria-labelledby="suscripcion" className={SECTION}>
      <h2 id="suscripcion" className="font-display text-lg font-semibold text-[var(--content-ink)]">
        Suscripción
      </h2>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-[var(--content-ink-dim)]">Tarjeta</dt>
          <dd className="font-medium text-[var(--content-ink)]">{sub.paymentMethod ? cardLabel(sub.paymentMethod) : "Sin tarjeta"}</dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--content-ink-dim)]">Saldo a favor</dt>
          <dd className="font-medium tabular text-[var(--content-ink)]">{formatUsd(sub.creditCents)}</dd>
        </div>
        {sub.currentPeriodEnd && (
          <div>
            <dt className="text-xs text-[var(--content-ink-dim)]">
              {sub.cancelAtPeriodEnd ? "Termina el" : sub.autoRenew ? "Próximo cobro" : "Vence el"}
            </dt>
            <dd className="font-medium text-[var(--content-ink)]">
              {formatDate(sub.currentPeriodEnd)}
              {!sub.cancelAtPeriodEnd && dueIn !== null && dueIn <= EARLY_RENEWAL_DAYS && (
                <span className="ml-2 rounded-full bg-amber/15 px-2 py-0.5 text-xs font-semibold text-amber">{dueLabel(dueIn)}</span>
              )}
            </dd>
          </div>
        )}
      </dl>

      {!sub.cancelAtPeriodEnd && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--content-border)] p-3">
          <div className="min-w-0">
            <p id="pago-automatico" className="text-sm font-medium text-[var(--content-ink)]">
              Pago automático
            </p>
            <p className="text-xs text-[var(--content-ink-dim)]">
              {sub.autoRenew
                ? "Al vencer, se cobra solo a tu tarjeta guardada."
                : "No se cobra solo: desde 5 días antes del vencimiento puedes renovar, y te avisamos por correo."}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={sub.autoRenew}
            aria-labelledby="pago-automatico"
            disabled={autoRenew.isPending}
            onClick={() => autoRenew.mutate(!sub.autoRenew)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
              sub.autoRenew ? "bg-accent" : "bg-[var(--content-border)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${sub.autoRenew ? "translate-x-5" : "translate-x-0.5"}`}
            />
          </button>
        </div>
      )}

      {renewal && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-[var(--content-ink-dim)]">
            {renewal.available
              ? `Puedes pagar ya el próximo período (${formatUsd(renewal.total)}): se suma desde el ${formatDate(renewal.periodStart)}, sin perder días.`
              : `Podrás renovar por adelantado desde el ${formatDate(renewal.opensAt)}.`}
          </p>
          {renewal.available && (
            <Link to={RENEW_PATH} className={PRIMARY}>
              Renovar ahora
            </Link>
          )}
        </div>
      )}
      {account.downgradeGraceUntil && (
        <p role="note" className="mt-3 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-sm text-[var(--content-ink)]">
          Hasta el {formatDate(account.downgradeGraceUntil)} se mantienen los límites de tu plan anterior para que te ajustes. Si
          después sigues por encima, la cuenta quedará en solo lectura hasta que te ajustes o mejores el plan.
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {sub.cancelAtPeriodEnd ? (
          <>
            <p className="text-sm text-[var(--content-ink-dim)]">
              Cancelaste la suscripción: sigue activa hasta el {sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd) : "final del período"}.
            </p>
            <ActionButton onClick={() => resume.mutate()} disabled={resume.isPending}>
              Seguir con la suscripción
            </ActionButton>
          </>
        ) : confirming ? (
          <>
            <p className="text-sm text-[var(--content-ink)]">
              Tu equipo seguirá usando Tekzaya hasta el final del período. Luego guardamos los datos 90 días. ¿Cancelar?
            </p>
            <button
              type="button"
              onClick={() => cancel.mutate()}
              disabled={cancel.isPending}
              className="rounded-lg border border-red/50 px-3 py-1.5 text-sm font-semibold text-red hover:bg-red/10 disabled:opacity-60"
            >
              Sí, cancelar
            </button>
            <ActionButton onClick={() => setConfirming(false)}>No</ActionButton>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="text-sm font-medium text-[var(--content-ink-dim)] underline-offset-2 hover:text-red hover:underline"
          >
            Cancelar la suscripción
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red">
          {error}
        </p>
      )}
    </section>
  );
}

export function InvoicesSection({ invoices, demoMode }: { invoices: InvoiceView[]; demoMode: boolean }) {
  return (
    <section aria-labelledby="facturas">
      <h2 id="facturas" className="mb-3 font-display text-lg font-semibold text-[var(--content-ink)]">
        Facturas
      </h2>
      {invoices.length === 0 ? (
        <p className="text-sm text-[var(--content-ink-dim)]">Todavía no hay facturas. La primera llega al elegir un plan.</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)]">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-[var(--content-border)] text-left text-xs text-[var(--content-ink-dim)]">
                <th scope="col" className="px-4 py-2 font-medium">Número</th>
                <th scope="col" className="px-4 py-2 font-medium">Fecha</th>
                <th scope="col" className="px-4 py-2 font-medium">Concepto</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">Total</th>
                <th scope="col" className="px-4 py-2 font-medium">Estado</th>
                <th scope="col" className="px-4 py-2 font-medium"><span className="sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.number} className="border-b border-[var(--content-border)] last:border-0">
                  <td className="px-4 py-2.5 font-medium tabular text-[var(--content-ink)]">{invoice.number}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-[var(--content-ink-dim)]">{shortDate.format(new Date(invoice.issuedAt))}</td>
                  <td className="max-w-[280px] truncate px-4 py-2.5 text-[var(--content-ink)]" title={invoice.lines[0]?.description}>
                    {invoice.lines[0]?.description ?? "—"}
                  </td>
                  <td className="px-4 py-2.5 text-right font-medium tabular text-[var(--content-ink)]">{formatUsd(invoice.total)}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        invoice.status === "failed"
                          ? "bg-red/15 text-red"
                          : invoice.status === "open"
                            ? "bg-amber/15 text-amber"
                            : "bg-green/15 text-green"
                      }`}
                    >
                      {INVOICE_STATUS_LABELS[invoice.status]}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex justify-end gap-2">
                      {isUnpaidInvoice(invoice.status) && <Link to={payInvoicePath(invoice.number)} className="text-xs font-semibold text-accent-ink hover:underline">Pagar</Link>}
                      <a
                        href={invoicePdfUrl(invoice.number)}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Descargar ${invoice.number} en PDF`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
                      >
                        <DownloadIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        PDF
                      </a>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {demoMode && <p className="mt-2 text-xs text-[var(--content-ink-dim)]">Documentos de demostración sin validez fiscal.</p>}
    </section>
  );
}

/**
 * Controles para la presentación (§7.7): adelantar el reloj de facturación,
 * forzar un impago o marcar una factura como pagada. Pasarán a la consola (F5).
 */
export function DemoControlsSection({ account }: { account: BillingAccount }) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState(7);
  const [last, setLast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: (action: () => Promise<DemoResult>) => action(),
    onSuccess: (data) => {
      setError(null);
      setLast(data.result);
      queryClient.setQueryData(["billing", "account"], data.account);
      void queryClient.invalidateQueries({ queryKey: ["billing"] });
      // Los avisos fijos de la app (impago, solo lectura) salen de `/me`.
      void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
    },
    onError: (cause) => setError(cause.message),
  });

  const sub = account.subscription;
  const failed = account.invoices.find((invoice) => isUnpaidInvoice(invoice.status));

  return (
    <section aria-labelledby="demo" className="rounded-2xl border border-dashed border-[var(--content-border)] p-5">
      <h2 id="demo" className="font-display text-lg font-semibold text-[var(--content-ink)]">
        Controles de la demostración
      </h2>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">
        Para enseñar el ciclo de cobro sin esperar días. Solo mueven el reloj de facturación de tu empresa, no el SLA. Reloj de
        facturación: <strong className="text-[var(--content-ink)]">{formatDate(account.state.now)}</strong>.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {sub && (sub.status === "active" || sub.status === "trialing") && (
          <ActionButton disabled={run.isPending} onClick={() => run.mutate(demoControls.nextRenewal)}>
            {sub.status === "trialing" ? "Ir al fin de la prueba" : "Ir a la próxima renovación"}
          </ActionButton>
        )}
        <span className="inline-flex items-center gap-1.5">
          <label htmlFor="demo-days" className="whitespace-nowrap text-xs text-[var(--content-ink-dim)]">
            Días a adelantar
          </label>
          <input
            id="demo-days"
            type="number"
            min={1}
            max={400}
            value={days}
            onChange={(event) => setDays(Math.min(400, Math.max(1, Number(event.target.value) || 1)))}
            className={`${INPUT_CLASS} w-20 py-1`}
          />
          <ActionButton disabled={run.isPending} onClick={() => run.mutate(() => demoControls.advanceClock({ days }))}>
            Adelantar el reloj
          </ActionButton>
        </span>
        {sub?.status === "trialing" && (
          <ActionButton disabled={run.isPending} onClick={() => run.mutate(demoControls.endTrial)}>
            Terminar la prueba ahora
          </ActionButton>
        )}
        {sub?.status === "active" && (
          <ActionButton disabled={run.isPending} onClick={() => run.mutate(demoControls.failNextRenewal)}>
            Simular un pago fallido en la próxima renovación
          </ActionButton>
        )}
        {failed && (
          <ActionButton disabled={run.isPending} onClick={() => run.mutate(() => demoControls.markPaid(failed.number))}>
            Marcar {failed.number} como pagada
          </ActionButton>
        )}
      </div>
      <p role="status" className="mt-3 min-h-5 text-sm text-[var(--content-ink)]">
        {last && `Resultado: ${last}.`}
      </p>
      {error && (
        <p role="alert" className="text-sm text-red">
          {error}
        </p>
      )}
    </section>
  );
}
