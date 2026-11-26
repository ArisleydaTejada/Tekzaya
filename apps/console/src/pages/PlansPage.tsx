import {
  PLAN_FEATURE_LABELS,
  PLAN_FEATURES,
  type PlanLimits,
  type PlatformPlan,
  type UpdateCatalogPlanInput,
} from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { applyPlanPrice, getPlans, messageOf, updatePlan } from "../api";
import { useCan } from "../App";
import { Card, ErrorBox, INPUT, LABEL, Loading, PageTitle, PRIMARY, SECONDARY } from "../components/ui";

/** Consola → Planes (plan SaaS §8.2, pantalla 5): el catálogo, editable por el dueño. */
export default function PlansPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ["plans"], queryFn: getPlans });

  if (isLoading) return <Loading label="Cargando planes" />;

  if (!data) return <ErrorBox error={error} />;

  return (
    <>
      <PageTitle
        title="Planes"
        subtitle="Precio fijo por empresa y un límite de técnicos. Un precio nuevo vale para las altas; los clientes actuales conservan el suyo hasta que se les aplique."
      />
      <div className="grid gap-4 xl:grid-cols-3">
        {data.map((plan) => (
          <PlanEditor key={plan.code} plan={plan} />
        ))}
      </div>
    </>
  );
}

const LIMIT_FIELDS: { key: keyof PlanLimits; label: string }[] = [
  { key: "maxAgents", label: "Técnicos" },
  { key: "maxAreas", label: "Áreas" },
  { key: "maxAssets", label: "Activos" },
  { key: "maxPreventivePlans", label: "Planes preventivos" },
  { key: "maxSupervisorsPerArea", label: "Supervisores por área" },
  { key: "maxAdmins", label: "Administradores" },
  { key: "storageGb", label: "Almacenamiento (GB)" },
  { key: "storageGbPerAgent", label: "GB extra por técnico" },
  { key: "aiActionsPerMonth", label: "Acciones de IA al mes" },
  { key: "auditRetentionDays", label: "Días de auditoría" },
];

const toText = (value: number | null) => (value === null ? "" : String(value));

const numberOrNull = (text: string) => (text.trim() ? Number(text) : null);

function PlanEditor({ plan }: { plan: PlatformPlan }) {
  const can = useCan("plans");
  const queryClient = useQueryClient();
  const priceOf = (interval: "month" | "year") => (plan.prices.find((price) => price.interval === interval)?.amount ?? 0) / 100;
  const [name, setName] = useState(plan.name);
  const [tagline, setTagline] = useState(plan.tagline);
  const [month, setMonth] = useState(String(priceOf("month")));
  const [year, setYear] = useState(String(priceOf("year")));

  const [limits, setLimits] = useState<Record<keyof PlanLimits, string>>(() => ({
    maxAgents: toText(plan.limits.maxAgents),
    maxAreas: toText(plan.limits.maxAreas),
    maxAssets: toText(plan.limits.maxAssets),
    maxPreventivePlans: toText(plan.limits.maxPreventivePlans),
    maxSupervisorsPerArea: toText(plan.limits.maxSupervisorsPerArea ?? null),
    maxAdmins: toText(plan.limits.maxAdmins ?? null),
    storageGb: toText(plan.limits.storageGb),
    storageGbPerAgent: toText(plan.limits.storageGbPerAgent),
    aiActionsPerMonth: toText(plan.limits.aiActionsPerMonth),
    auditRetentionDays: toText(plan.limits.auditRetentionDays),
  }));

  const [features, setFeatures] = useState(plan.features);
  const [flags, setFlags] = useState({ isPublic: plan.isPublic, isActive: plan.isActive, highlighted: plan.highlighted });

  const save = useMutation({
    mutationFn: (input: UpdateCatalogPlanInput) => updatePlan(plan.code, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["plans"] }),
  });

  const apply = useMutation({ mutationFn: () => applyPlanPrice(plan.code) });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();

    // Vacío es "sin límite", salvo los GB por técnico, que no admiten `null`.
    const parsedLimits: PlanLimits = {
      maxAgents: numberOrNull(limits.maxAgents),
      maxAreas: numberOrNull(limits.maxAreas),
      maxAssets: numberOrNull(limits.maxAssets),
      maxPreventivePlans: numberOrNull(limits.maxPreventivePlans),
      maxSupervisorsPerArea: numberOrNull(limits.maxSupervisorsPerArea),
      maxAdmins: numberOrNull(limits.maxAdmins),
      storageGb: numberOrNull(limits.storageGb),
      storageGbPerAgent: numberOrNull(limits.storageGbPerAgent) ?? 0,
      aiActionsPerMonth: numberOrNull(limits.aiActionsPerMonth),
      auditRetentionDays: numberOrNull(limits.auditRetentionDays),
    };

    save.mutate({
      name,
      tagline,
      ...flags,
      prices: [
        { interval: "month", amount: Math.round(Number(month) * 100), currency: "USD" },
        { interval: "year", amount: Math.round(Number(year) * 100), currency: "USD" },
      ],
      limits: parsedLimits,
      features,
    });
  };

  return (
    <Card title={`${plan.name} · ${plan.customers} ${plan.customers === 1 ? "cliente" : "clientes"}`}>
      <form onSubmit={onSubmit}>
        <fieldset disabled={!can} className="flex flex-col gap-3">
          <legend className="sr-only">Plan {plan.name}</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className={LABEL}>
              Nombre
              <input className={`${INPUT} mt-0.5`} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className={LABEL}>
              Descripción
              <input className={`${INPUT} mt-0.5`} value={tagline} onChange={(e) => setTagline(e.target.value)} />
            </label>
            <label className={LABEL}>
              Precio mensual (USD)
              <input type="number" min={0} step="0.01" className={`${INPUT} mt-0.5 tabular`} value={month} onChange={(e) => setMonth(e.target.value)} />
            </label>
            <label className={LABEL}>
              Precio anual (USD)
              <input type="number" min={0} step="0.01" className={`${INPUT} mt-0.5 tabular`} value={year} onChange={(e) => setYear(e.target.value)} />
            </label>
          </div>
          <div>
            <p className={LABEL}>Límites (vacío = sin límite)</p>
            <div className="grid grid-cols-2 gap-2">
              {LIMIT_FIELDS.map(({ key, label }) => (
                <label key={key} className="text-xs text-[var(--content-ink-dim)]">
                  {label}
                  <input
                    type="number"
                    min={0}
                    className={`${INPUT} mt-0.5 tabular`}
                    value={limits[key]}
                    onChange={(e) => setLimits((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
          </div>
          <div>
            <p className={LABEL}>Funciones</p>
            <ul className="grid gap-1">
              {PLAN_FEATURES.map((feature) => (
                <li key={feature}>
                  <label className="flex items-center gap-2 text-sm text-[var(--content-ink)]">
                    <input type="checkbox" checked={features[feature]} onChange={(e) => setFeatures((prev) => ({ ...prev, [feature]: e.target.checked }))} />
                    {PLAN_FEATURE_LABELS[feature]}
                  </label>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--content-ink)]">
            {(
              [
                ["isPublic", "Público"],
                ["isActive", "Activo"],
                ["highlighted", "Más elegido"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-1.5">
                <input type="checkbox" checked={flags[key]} onChange={(e) => setFlags((prev) => ({ ...prev, [key]: e.target.checked }))} />
                {label}
              </label>
            ))}
          </div>
          {can && (
            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--content-border)] pt-3">
              <button type="submit" className={PRIMARY} disabled={save.isPending}>
                Guardar
              </button>
              <button type="button" className={SECONDARY} disabled={apply.isPending} onClick={() => apply.mutate()}>
                Aplicar el precio a los clientes actuales
              </button>
            </div>
          )}
        </fieldset>
        <p role="status" className="mt-2 min-h-4 text-xs text-[var(--content-ink)]">
          {save.isSuccess && "Plan guardado. "}
          {apply.data && `Precio aplicado a ${apply.data.changed} suscripciones.`}
        </p>
        {(save.error ?? apply.error) && <p role="alert" className="text-xs text-red">{messageOf((save.error ?? apply.error)!)}</p>}
      </form>
    </Card>
  );
}
