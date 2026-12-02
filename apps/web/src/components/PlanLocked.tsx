import { PLAN_CATALOG, PLAN_FEATURE_LABELS, type PlanFeature } from "@tekzaya/shared";
import { Link, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { PLAN_PATH, useEntitlements } from "../auth/plan";
import { LockIcon } from "./icons";

/** El plan más barato que incluye la función. */
function cheapestPlanWith(feature: PlanFeature) {
  return PLAN_CATALOG.find((plan) => plan.isPublic && plan.features[feature]);
}

/**
 * Lo que ve quien abre una función que su plan no incluye (plan SaaS §4.4): qué
 * es, qué plan la trae y, para el administrador, el camino para cambiar de plan.
 */
export function PlanLocked({ feature, description }: { feature: PlanFeature; description?: string }) {
  const { me } = useAuth();
  const ent = useEntitlements();
  const target = cheapestPlanWith(feature);
  const isAdmin = me?.role === "admin";

  return (
    <section
      aria-labelledby="plan-locked-title"
      className="mx-auto mt-10 flex max-w-lg flex-col items-center rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] px-8 py-10 text-center"
    >
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-accent/15 text-accent-ink">
        <LockIcon className="h-6 w-6" aria-hidden="true" />
      </span>
      <h1 id="plan-locked-title" className="font-display text-xl font-semibold text-[var(--content-ink)]">
        {PLAN_FEATURE_LABELS[feature]} no está en tu plan
      </h1>
      <p className="mt-2 text-sm text-[var(--content-ink-dim)]">
        {description ?? `Tu empresa usa el plan ${ent.planName}.`}{" "}
        {target && `Está incluido desde el plan ${target.name}.`}
      </p>
      {isAdmin ? (
        <Link
          to={PLAN_PATH}
          className="mt-6 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-dim"
        >
          Ver planes
        </Link>
      ) : (
        <p className="mt-6 text-sm text-[var(--content-ink-dim)]">Pídele al administrador de tu empresa que mejore el plan.</p>
      )}
    </section>
  );
}

/** Guarda de ruta: sin la función en el plan, la pantalla de candado en vez de la página. */
export function RequireFeature({ feature, description }: { feature: PlanFeature; description?: string }) {
  const ent = useEntitlements();

  if (!ent.features[feature]) return <PlanLocked feature={feature} {...(description ? { description } : {})} />;

  return <Outlet />;
}
