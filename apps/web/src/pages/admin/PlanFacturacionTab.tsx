import {
  downgradeConflicts,
  formatCount,
  formatUsd,
  GB,
  PLAN_FEATURE_LABELS,
  PLAN_FEATURES,
  priceFor,
  reachedThreshold,
  type BillingInterval,
  type BillingOverview,
  type PlanDefinition,
  type SubscriptionStatus,
  type UsageRow,
} from "@tekzaya/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { billingKeys, getBilling } from "../../api/billing";
import { CheckIcon, LockIcon } from "../../components/icons";

/**
 * Administración → Plan y facturación (plan SaaS §4.5): el plan actual, el uso
 * frente a los límites y los planes para comparar. Cambiar de plan con pago
 * llega con el cobro simulado (F4); aquí ya se ve qué cuesta y qué sobraría.
 */

const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  trialing: "En prueba",
  active: "Activa",
  past_due: "Pago pendiente",
  canceled: "Cancelada",
  incomplete: "Incompleta",
};

const dateFormat = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric" });

function amount(row: Pick<UsageRow, "key">, n: number): string {
  if (row.key === "storage") {
    const gb = n / GB;

    return gb < 1 ? `${formatCount(Math.round(gb * 1024))} MB` : `${formatCount(Math.round(gb * 10) / 10)} GB`;
  }

  return formatCount(n);
}

export function PlanFacturacionTab() {
  const { data, isLoading, isError } = useQuery({ queryKey: billingKeys.overview, queryFn: getBilling });

  if (isLoading) return <div role="status" aria-label="Cargando plan" className="h-64 animate-pulse rounded-2xl bg-[var(--content-surface)]" />;

  if (isError || !data) return <p className="text-sm text-red">No se pudo cargar el plan. Recarga la página.</p>;

  return (
    <div className="flex flex-col gap-6">
      {/* §7.2: en todas las pantallas de facturación. */}
      <p
        role="note"
        className="rounded-lg border border-amber/40 bg-amber/10 px-4 py-2 text-sm font-medium text-[var(--content-ink)]"
      >
        Modo demostración: no se realizan cobros reales.
      </p>
      <CurrentPlan data={data} />
      <UsageSection rows={data.usage} />
      <PlansSection data={data} />
    </div>
  );
}

function CurrentPlan({ data }: { data: BillingOverview }) {
  const { entitlements: ent, subscription: sub } = data;
  const plan = data.plans.find((p) => p.code === ent.planCode);

  return (
    <section
      aria-labelledby="plan-actual"
      className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5"
    >
      <div>
        <p className="font-display text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--content-ink-dim)]">Plan actual</p>
        <h2 id="plan-actual" className="mt-1 font-display text-2xl font-semibold text-[var(--content-ink)]">
          {ent.planName}
        </h2>
        <p className="mt-1 text-sm text-[var(--content-ink-dim)]">
          {plan ? `${plan.tagline}.` : "Tu empresa no tiene un plan asignado: no hay límites."} Incluye Tickets y Mantenimiento.
        </p>
      </div>
      {sub && (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
          <Fact label="Estado" value={STATUS_LABEL[sub.status]} />
          <Fact label="Técnicos contratados" value={String(sub.seats)} />
          <Fact label="Facturación" value={sub.interval === "year" ? "Anual" : "Mensual"} />
          {sub.status === "trialing" && sub.trialEndsAt ? (
            <Fact label="La prueba termina" value={dateFormat.format(new Date(sub.trialEndsAt))} />
          ) : sub.currentPeriodEnd ? (
            <Fact
              label={sub.cancelAtPeriodEnd ? "Termina el" : "Próxima renovación"}
              value={dateFormat.format(new Date(sub.currentPeriodEnd))}
            />
          ) : null}
        </dl>
      )}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-[var(--content-ink-dim)]">{label}</dt>
      <dd className="font-medium text-[var(--content-ink)]">{value}</dd>
    </div>
  );
}

function UsageSection({ rows }: { rows: UsageRow[] }) {
  return (
    <section aria-labelledby="uso-del-plan">
      <h2 id="uso-del-plan" className="mb-3 font-display text-lg font-semibold text-[var(--content-ink)]">
        Uso frente a límites
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((row) => (
          <UsageBar key={row.key} row={row} />
        ))}
      </ul>
      <p className="mt-2 text-xs text-[var(--content-ink-dim)]">
        Técnicos son quienes atienden tickets u órdenes, incluidas las invitaciones pendientes. Los solicitantes son ilimitados.
      </p>
    </section>
  );
}

function UsageBar({ row }: { row: UsageRow }) {
  const level = reachedThreshold(row.used, row.limit);
  const pct = row.limit === null ? 0 : row.limit === 0 ? 100 : Math.min(100, (row.used / row.limit) * 100);
  const notIncluded = row.limit === 0;
  const fill = level === 100 ? "bg-red" : level === 80 ? "bg-amber" : "bg-accent";

  return (
    <li className="rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-[var(--content-ink)]">{row.label}</span>
        <span className="tabular text-sm text-[var(--content-ink-dim)]">
          {notIncluded ? (
            <span className="inline-flex items-center gap-1">
              <LockIcon className="h-3.5 w-3.5" aria-hidden="true" /> No incluido
            </span>
          ) : row.limit === null ? (
            `${amount(row, row.used)} · sin límite`
          ) : (
            `${amount(row, row.used)} de ${amount(row, row.limit)}`
          )}
        </span>
      </div>
      {row.limit !== null && !notIncluded && (
        <div
          role="meter"
          aria-label={row.label}
          aria-valuemin={0}
          aria-valuemax={row.limit}
          aria-valuenow={Math.min(row.used, row.limit)}
          aria-valuetext={`${amount(row, row.used)} de ${amount(row, row.limit)}`}
          className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--content-bg)]"
        >
          <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      {level === 100 && !notIncluded && (
        <p className="mt-2 text-xs text-red">Llegaste al límite: mejora tu plan para crear más.</p>
      )}
    </li>
  );
}

function PlansSection({ data }: { data: BillingOverview }) {
  const agents = data.usage.find((row) => row.key === "agents")?.used ?? 1;
  const [interval, setInterval] = useState<BillingInterval>(data.subscription?.interval ?? "month");
  const [seats, setSeats] = useState(Math.max(1, data.subscription?.seats ?? agents));

  return (
    <section aria-labelledby="planes" id="planes">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="planes" className="font-display text-lg font-semibold text-[var(--content-ink)]">
            Cambiar de plan
          </h2>
          <p className="text-sm text-[var(--content-ink-dim)]">Precio por técnico. La facturación anual lleva 2 meses gratis.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-[var(--content-ink)]">
            ¿Cuántos técnicos?
            <input
              type="number"
              min={1}
              max={9999}
              value={seats}
              onChange={(event) => setSeats(Math.max(1, Number(event.target.value) || 1))}
              className="w-20 rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] px-2 py-1 tabular"
            />
          </label>
          <div role="radiogroup" aria-label="Período de facturación" className="flex rounded-lg border border-[var(--content-border)] p-0.5">
            {(["month", "year"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={interval === value}
                onClick={() => setInterval(value)}
                className={`rounded-md px-3 py-1 text-sm font-medium ${
                  interval === value ? "bg-accent text-white" : "text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
                }`}
              >
                {value === "month" ? "Mensual" : "Anual"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ul className="grid gap-4 lg:grid-cols-3">
        {data.plans.map((plan) => (
          <PlanCard key={plan.code} plan={plan} data={data} interval={interval} seats={seats} />
        ))}
      </ul>
      <p className="mt-3 text-xs text-[var(--content-ink-dim)]">
        El cambio de plan se confirma en la página de pago simulado, que llega con el cobro de demostración.
      </p>
    </section>
  );
}

function PlanCard({
  plan,
  data,
  interval,
  seats,
}: {
  plan: PlanDefinition;
  data: BillingOverview;
  interval: BillingInterval;
  seats: number;
}) {
  const current = plan.code === data.entitlements.planCode;
  const billedSeats = Math.max(seats, plan.limits.minAgents);
  const total = priceFor(plan, interval, seats);
  const perSeat = plan.prices.find((price) => price.interval === interval)?.amount ?? 0;
  const tooMany = plan.limits.maxAgents !== null && seats > plan.limits.maxAgents;

  const { overLimits, lostFeatures } = current
    ? { overLimits: [], lostFeatures: [] }
    : downgradeConflicts(data.usage, plan, data.entitlements);

  return (
    <li
      className={`flex flex-col rounded-2xl border bg-[var(--content-surface)] p-5 ${
        current ? "border-accent" : "border-[var(--content-border)]"
      }`}
    >
      <div className="flex items-center gap-2">
        <h3 className="font-display text-lg font-semibold text-[var(--content-ink)]">{plan.name}</h3>
        {plan.highlighted && (
          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent-ink">Más elegido</span>
        )}
        {current && (
          <span className="ml-auto rounded-full bg-[var(--content-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--content-ink-dim)]">
            Tu plan
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">{plan.tagline}</p>
      <p className="mt-4">
        <span className="font-display text-3xl font-semibold tabular text-[var(--content-ink)]">{formatUsd(perSeat)}</span>
        <span className="text-sm text-[var(--content-ink-dim)]"> / técnico / {interval === "month" ? "mes" : "año"}</span>
      </p>
      <p className="mt-1 text-sm tabular text-[var(--content-ink)]">
        Total: <strong>{formatUsd(total)}</strong> {interval === "month" ? "al mes" : "al año"}
        {billedSeats > seats && <span className="text-[var(--content-ink-dim)]"> (mínimo {plan.limits.minAgents} técnicos)</span>}
      </p>

      <ul className="mt-4 flex flex-col gap-1.5 text-sm text-[var(--content-ink)]">
        <li>Tickets + Mantenimiento</li>
        <li>{plan.limits.maxAgents === null ? "Técnicos sin límite" : `Hasta ${plan.limits.maxAgents} técnicos`}</li>
        <li>Solicitantes ilimitados</li>
        <li>{plan.limits.maxAreas === null ? "Áreas ilimitadas" : `${plan.limits.maxAreas} áreas`}</li>
        <li>{plan.limits.maxAssets === null ? "Activos ilimitados" : `${formatCount(plan.limits.maxAssets)} activos`}</li>
        <li>
          {plan.limits.aiActionsPerMonth === 0
            ? "Sin IA"
            : plan.limits.aiActionsPerMonth === null
              ? "IA sin límite de acciones"
              : `IA: ${formatCount(plan.limits.aiActionsPerMonth)} acciones al mes`}
        </li>
        {PLAN_FEATURES.filter((feature) => plan.features[feature]).map((feature) => (
          <li key={feature} className="flex items-center gap-1.5">
            <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent-ink" aria-hidden="true" />
            {PLAN_FEATURE_LABELS[feature]}
          </li>
        ))}
      </ul>

      {(overLimits.length > 0 || lostFeatures.length > 0 || tooMany) && (
        <div role="note" className="mt-4 rounded-lg border border-amber/40 bg-amber/10 p-3 text-xs text-[var(--content-ink)]">
          {tooMany && <p>Este plan admite hasta {plan.limits.maxAgents} técnicos.</p>}
          {overLimits.map((row) => (
            <p key={row.key}>
              {row.label}: usas {amount(row, row.used)} y este plan permite {amount(row, row.newLimit)}.
            </p>
          ))}
          {lostFeatures.length > 0 && <p>Perderías: {lostFeatures.map((f) => PLAN_FEATURE_LABELS[f]).join(", ")}.</p>}
          {overLimits.length > 0 && <p className="mt-1">Tendrías 14 días para ajustarte después del cambio.</p>}
        </div>
      )}

      <div className="min-h-4 flex-1" />
      <button
        type="button"
        disabled
        className="rounded-lg border border-[var(--content-border)] px-3 py-2 text-sm font-semibold text-[var(--content-ink-dim)] disabled:cursor-not-allowed"
      >
        {current ? "Plan actual" : `Elegir ${plan.name} · próximamente`}
      </button>
    </li>
  );
}
