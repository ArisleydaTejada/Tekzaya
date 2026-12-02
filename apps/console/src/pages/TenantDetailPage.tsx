import {
  formatCount,
  formatUsd,
  GB,
  INVOICE_STATUS_LABELS,
  isUnpaidInvoice,
  BILLING_INTERVALS,
  PLAN_CODES,
  SUBSCRIPTION_EVENT_LABELS,
  type BillingInterval,
  type LimitsOverride,
  type PlanCode,
  type TenantDetail,
} from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getTenant, messageOf, tenantActions } from "../api";
import { useCan, useOperator } from "../App";
import { AXIS, ChartCard, dayLabel, GRID, Legend, SERIES, TOOLTIP } from "../components/charts";
import {
  Card,
  DANGER,
  Empty,
  ErrorBox,
  formatDate,
  formatDateTime,
  Health,
  INPUT,
  LABEL,
  Loading,
  optionOf,
  PRIMARY,
  SECONDARY,
  StatusBadge,
  Table,
  Td,
} from "../components/ui";

const PLAN_LABELS: Record<PlanCode, string> = { basic: "Básico", pro: "Profesional", enterprise: "Empresa" };

/** Consola → Detalle de un cliente (plan SaaS §8.2, pantalla 3). */
export default function TenantDetailPage() {
  const { id = "" } = useParams();
  const { data, isLoading, error } = useQuery({ queryKey: ["tenant", id], queryFn: () => getTenant(id) });

  if (isLoading) return <Loading label="Cargando el cliente" />;

  if (!data) return <ErrorBox error={error} />;

  const { tenant } = data;

  return (
    <>
      <Link to="/clientes" className="mb-2 inline-block text-sm text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]">
        ← Clientes
      </Link>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--content-ink)]">{tenant.name}</h1>
        <StatusBadge status={tenant.status} />
        <Health level={tenant.health} reasons={tenant.healthReasons} />
      </div>
      {tenant.healthReasons.length > 0 && (
        <p className="-mt-3 mb-4 text-sm text-[var(--content-ink-dim)]">{tenant.healthReasons.join(" · ")}</p>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="flex flex-col gap-4 xl:col-span-2">
          <SubscriptionCard data={data} />
          <UsageCard data={data} />
          <ActivityChart rows={data.activity} />
          <EventsCard events={data.events} />
          <InvoicesCard data={data} />
        </div>
        <div className="flex flex-col gap-4">
          <ProfileCard data={data} />
          <Actions data={data} />
          <Impersonate data={data} />
          <DemoControls data={data} />
          <Notes data={data} />
        </div>
      </div>
    </>
  );
}

/** Tras cada acción: la ficha, la lista y el resumen vuelven a pedirse. */
function useAction<T, R>(id: string, fn: (input: T) => Promise<R>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tenant", id] }),
        queryClient.invalidateQueries({ queryKey: ["tenants"] }),
        queryClient.invalidateQueries({ queryKey: ["overview"] }),
      ]),
  });
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[var(--content-ink-dim)]">{label}</dt>
      <dd className="text-sm font-medium text-[var(--content-ink)]">{children}</dd>
    </div>
  );
}

function SubscriptionCard({ data }: { data: TenantDetail }) {
  const sub = data.subscription;

  return (
    <Card title="Suscripción">
      {sub ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Fact label="Plan">{PLAN_LABELS[sub.planCode]}</Fact>
          <Fact label="Facturación">{sub.interval === "year" ? "Anual" : "Mensual"}</Fact>
          <Fact label="Precio del período">{formatUsd(sub.unitAmount)}</Fact>
          <Fact label="MRR">{formatUsd(data.tenant.mrr)}</Fact>
          {sub.status === "canceled" ? (
            <Fact label="Estado">Cancelada</Fact>
          ) : (
            <Fact label={sub.cancelAtPeriodEnd ? "Termina el" : sub.status === "trialing" ? "Fin de la prueba" : "Próxima renovación"}>
              {formatDate(sub.currentPeriodEnd)}
            </Fact>
          )}
        </dl>
      ) : (
        <Empty>Sin suscripción: la empresa no tiene plan y no tiene límites.</Empty>
      )}
    </Card>
  );
}

function usageAmount(key: string, value: number): string {
  return key === "storage" ? `${formatCount(Math.round((value / GB) * 10) / 10)} GB` : formatCount(value);
}

function UsageMeter({ label, used, limit, unitKey = "" }: { label: string; used: number; limit: number | null; unitKey?: string }) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;

  return (
    <li>
      <div className="flex justify-between gap-2 text-sm">
        <span className="text-[var(--content-ink)]">{label}</span>
        <span className="tabular text-[var(--content-ink-dim)]">
          {usageAmount(unitKey, used)} {limit === null ? "· sin límite" : `de ${usageAmount(unitKey, limit)}`}
        </span>
      </div>
      {limit !== null && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={Math.min(used, limit)}
          className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--content-bg)]"
        >
          <div className={`h-full rounded-full ${pct >= 100 ? "bg-red" : pct >= 80 ? "bg-amber" : "bg-accent"}`} style={{ width: `${pct}%` }} />
        </div>
      )}
    </li>
  );
}

function UsageCard({ data }: { data: TenantDetail }) {
  const { supervisors } = data;

  return (
    <Card title="Uso frente a límites">
      <ul className="grid gap-3 sm:grid-cols-2">
        {data.usage.map((row) => (
          <UsageMeter key={row.key} label={row.label} used={row.used} limit={row.limit} unitKey={row.key} />
        ))}
      </ul>
      <h3 className="mt-5 text-sm font-semibold text-[var(--content-ink)]">Supervisores por área</h3>
      {supervisors.areas.length ? (
        <ul className="mt-2 grid gap-3 sm:grid-cols-2">
          {supervisors.areas.map((area) => (
            <UsageMeter key={area.name} label={`Supervisores · ${area.name}`} used={area.used} limit={supervisors.limit} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-[var(--content-ink-dim)]">La empresa no tiene áreas activas.</p>
      )}
    </Card>
  );
}

function ActivityChart({ rows }: { rows: TenantDetail["activity"] }) {
  const series = [
    { key: "tickets", label: "Tickets", color: SERIES.primary },
    { key: "workOrders", label: "Órdenes de trabajo", color: SERIES.second },
  ] as const;

  return (
    <ChartCard
      title="Actividad por semana"
      description="Tickets y órdenes creados, y personas activas en 30 días al cierre de la semana."
      table={{
        head: ["Semana del", "Tickets", "Órdenes", "Activos 30 días"],
        rows: rows.map((row) => [dayLabel(row.week), row.tickets, row.workOrders, row.activeUsers]),
      }}
    >
      {rows.length ? (
        <>
          <Legend items={series.map(({ label, color }) => ({ label, color }))} />
          <ResponsiveContainer height="88%">
            <LineChart data={rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="week" tickFormatter={dayLabel} {...AXIS} />
              <YAxis allowDecimals={false} width={36} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={(value) => `Semana del ${dayLabel(value)}`} formatter={(value, name) => [value, series.find((s) => s.key === name)?.label ?? name]} />
              {series.map((item) => (
                <Line key={item.key} type="monotone" dataKey={item.key} stroke={item.color} strokeWidth={2} dot={{ r: 3 }} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </>
      ) : (
        <Empty>Sin instantáneas de uso todavía.</Empty>
      )}
    </ChartCard>
  );
}

function EventsCard({ events }: { events: TenantDetail["events"] }) {
  return (
    <Card title="Historial de la suscripción">
      {events.length ? (
        <ol className="flex flex-col divide-y divide-[var(--content-border)] text-sm">
          {events.map((event, i) => (
            <li key={i} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
              <span className="font-medium text-[var(--content-ink)]">{SUBSCRIPTION_EVENT_LABELS[event.type] ?? event.type}</span>
              <span className="flex-1 text-xs text-[var(--content-ink-dim)]">{event.detail}</span>
              <span className="whitespace-nowrap text-xs text-[var(--content-ink-dim)]">{formatDateTime(event.at)}</span>
            </li>
          ))}
        </ol>
      ) : (
        <Empty>Sin eventos.</Empty>
      )}
    </Card>
  );
}

function InvoicesCard({ data }: { data: TenantDetail }) {
  const can = useCan("billing");
  const id = data.tenant.id;
  const markPaid = useAction(id, (number: string) => tenantActions.markPaid(id, number));
  const refund = useAction(id, (number: string) => tenantActions.refund(id, number));
  const error = markPaid.error ?? refund.error;

  return (
    <Card title="Facturas y pagos simulados">
      {data.invoices.length ? (
        <Table label="Facturas" head={["Número", "Fecha", "Total", "Estado", ""]}>
          {data.invoices.map((invoice) => (
            <tr key={invoice.number}>
              <Td className="tabular">{invoice.number}</Td>
              <Td>{formatDate(invoice.issuedAt)}</Td>
              <Td className="tabular">{formatUsd(invoice.total)}</Td>
              <Td>
                {INVOICE_STATUS_LABELS[invoice.status]}
                {invoice.failureReason && <span className="block text-xs text-[var(--content-ink-dim)]">{invoice.failureReason}</span>}
              </Td>
              <Td className="text-right">
                {can && isUnpaidInvoice(invoice.status) && (
                  <button type="button" className={SECONDARY} disabled={markPaid.isPending} onClick={() => markPaid.mutate(invoice.number)}>
                    Marcar como pagada
                  </button>
                )}
                {can && invoice.status === "paid" && invoice.total > 0 && (
                  <button type="button" className={SECONDARY} disabled={refund.isPending} onClick={() => refund.mutate(invoice.number)}>
                    Reembolsar
                  </button>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>Sin facturas.</Empty>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-red">
          {messageOf(error)}
        </p>
      )}
    </Card>
  );
}

function ProfileCard({ data }: { data: TenantDetail }) {
  const { tenant } = data;

  return (
    <Card title="Ficha">
      <dl className="flex flex-col gap-2">
        <Fact label="Subdominio">{tenant.slug}</Fact>
        <Fact label="Alta">{formatDate(tenant.createdAt)}</Fact>
        <Fact label="Zona horaria">{tenant.timezone}</Fact>
        <Fact label="Último acceso">{formatDate(tenant.lastActivityAt)}</Fact>
        {tenant.billingClockOffsetDays > 0 && <Fact label="Reloj de facturación">Adelantado {tenant.billingClockOffsetDays} días (demostración)</Fact>}
        <Fact label="Administradores">
          {data.admins.length ? (
            <ul>
              {data.admins.map((admin) => (
                <li key={admin.id} className="font-normal">
                  {admin.name} · <a href={`mailto:${admin.email}`} className="text-accent-ink hover:underline">{admin.email}</a>
                </li>
              ))}
            </ul>
          ) : (
            "—"
          )}
        </Fact>
      </dl>
    </Card>
  );
}

function Actions({ data }: { data: TenantDetail }) {
  const id = data.tenant.id;
  const navigate = useNavigate();
  const canBilling = useCan("billing");
  const canAdjust = useCan("adjust");
  const canSuspend = useCan("suspend");
  const [planCode, setPlanCode] = useState<PlanCode>(data.subscription?.planCode ?? "pro");
  const [interval, setInterval] = useState<BillingInterval>(data.subscription?.interval ?? "month");
  const [days, setDays] = useState(7);
  const [confirmDelete, setConfirmDelete] = useState("");

  const changePlan = useAction(id, () => tenantActions.changePlan(id, planCode, interval));
  const extend = useAction(id, () => tenantActions.extendTrial(id, days));
  const suspend = useAction(id, () => tenantActions.suspend(id));
  const reactivate = useAction(id, () => tenantActions.reactivate(id));
  const remove = useMutation({ mutationFn: () => tenantActions.remove(id), onSuccess: () => navigate("/clientes") });
  const error = changePlan.error ?? extend.error ?? suspend.error ?? reactivate.error ?? remove.error;

  if (!canBilling && !canAdjust && !canSuspend) return null;

  return (
    <Card title="Acciones">
      <div className="flex flex-col gap-4">
        {canBilling && (
          <div>
            <p className={LABEL}>Cambiar plan (sin cobro)</p>
            <div className="flex gap-2">
              <select aria-label="Plan" className={INPUT} value={planCode} onChange={(e) => setPlanCode(optionOf(PLAN_CODES, e.target.value, planCode))}>
                {PLAN_CODES.map((code) => (
                  <option key={code} value={code}>
                    {PLAN_LABELS[code]}
                  </option>
                ))}
              </select>
              <select aria-label="Facturación" className={INPUT} value={interval} onChange={(e) => setInterval(optionOf(BILLING_INTERVALS, e.target.value, interval))}>
                <option value="month">Mensual</option>
                <option value="year">Anual</option>
              </select>
              <button type="button" className={PRIMARY} disabled={changePlan.isPending} onClick={() => changePlan.mutate(undefined)}>
                Aplicar
              </button>
            </div>
          </div>
        )}
        {canAdjust && data.subscription?.status === "trialing" && (
          <div>
            <p className={LABEL}>Extender la prueba</p>
            <div className="flex gap-2">
              <input
                aria-label="Días"
                type="number"
                min={1}
                max={90}
                className={`${INPUT} w-24`}
                value={days}
                onChange={(e) => setDays(Math.max(1, Math.min(90, Number(e.target.value) || 1)))}
              />
              <button type="button" className={SECONDARY} disabled={extend.isPending} onClick={() => extend.mutate(undefined)}>
                Extender {days} días
              </button>
            </div>
          </div>
        )}
        {canAdjust && <LimitsForm data={data} />}
        {canSuspend && (
          <div className="flex flex-col gap-2 border-t border-[var(--content-border)] pt-3">
            {data.tenant.status === "suspended" ? (
              <button type="button" className={SECONDARY} disabled={reactivate.isPending} onClick={() => reactivate.mutate(undefined)}>
                Reactivar la empresa
              </button>
            ) : (
              <button type="button" className={DANGER} disabled={suspend.isPending} onClick={() => suspend.mutate(undefined)}>
                Suspender la empresa
              </button>
            )}
            <label htmlFor="confirm-delete" className="text-xs text-[var(--content-ink-dim)]">
              Para dar de baja la empresa, escribe <strong>{data.tenant.slug}</strong>
            </label>
            <div className="flex gap-2">
              <input id="confirm-delete" className={INPUT} value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} />
              <button
                type="button"
                className={DANGER}
                disabled={confirmDelete !== data.tenant.slug || remove.isPending}
                onClick={() => remove.mutate()}
              >
                Dar de baja
              </button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-red">
            {messageOf(error)}
          </p>
        )}
      </div>
    </Card>
  );
}

const LIMIT_FIELDS = [
  { key: "maxAgents", label: "Técnicos" },
  { key: "maxAdmins", label: "Administradores" },
  { key: "maxAreas", label: "Áreas" },
  { key: "maxAssets", label: "Activos" },
  { key: "aiActionsPerMonth", label: "Acciones de IA al mes" },
  { key: "storageGb", label: "Almacenamiento (GB)" },
] as const;

type LimitField = (typeof LIMIT_FIELDS)[number]["key"];

/** Excepciones pactadas a mano: vacío es "lo del plan"; "sin límite" quita el tope. */
function LimitsForm({ data }: { data: TenantDetail }) {
  const id = data.tenant.id;
  const current = data.tenant.limitsOverride ?? {};

  const textOf = (value: number | null | undefined) => (value === undefined ? "" : value === null ? "sin límite" : String(value));

  const initial: Record<LimitField, string> = {
    maxAgents: textOf(current.maxAgents),
    maxAdmins: textOf(current.maxAdmins),
    maxAreas: textOf(current.maxAreas),
    maxAssets: textOf(current.maxAssets),
    aiActionsPerMonth: textOf(current.aiActionsPerMonth),
    storageGb: textOf(current.storageGb),
  };

  const [values, setValues] = useState(initial);
  const save = useAction(id, (override: LimitsOverride | null) => tenantActions.setLimits(id, override));

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const override: LimitsOverride = {};

    for (const { key } of LIMIT_FIELDS) {
      const text = values[key].trim().toLowerCase();

      if (!text) continue;

      override[key] = text === "sin límite" || text === "sin limite" ? null : Number(text);
    }

    save.mutate(Object.keys(override).length ? override : null);
  };

  return (
    <form onSubmit={onSubmit}>
      <p className={LABEL}>Excepciones a los límites del plan</p>
      <div className="grid grid-cols-2 gap-2">
        {LIMIT_FIELDS.map(({ key, label }) => (
          <label key={key} className="text-xs text-[var(--content-ink-dim)]">
            {label}
            <input
              className={`${INPUT} mt-0.5`}
              placeholder="Lo del plan"
              value={values[key]}
              onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-[var(--content-ink-dim)]">Un número, «sin límite», o vacío para usar el del plan.</p>
      <button type="submit" className={`${SECONDARY} mt-2`} disabled={save.isPending}>
        Guardar excepciones
      </button>
      {save.isSuccess && <span className="ml-2 text-xs text-green">Guardado</span>}
      {save.error && <p className="mt-1 text-xs text-red">{messageOf(save.error)}</p>}
    </form>
  );
}

/** Suplantación (§8.4): motivo obligatorio, 30 minutos, solo lectura salvo el dueño. */
function Impersonate({ data }: { data: TenantDetail }) {
  const can = useCan("impersonate");
  const operator = useOperator();
  const [userId, setUserId] = useState(data.admins[0]?.id ?? data.users[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [write, setWrite] = useState(false);

  const go = useMutation({
    mutationFn: () => tenantActions.impersonate(data.tenant.id, { userId, reason, write }),
    onSuccess: ({ url }) => window.open(url, "_blank", "noopener"),
  });

  if (!can) return null;

  if (!data.users.length) {
    return (
      <Card title="Ver como un usuario">
        <Empty>Esta empresa no tiene personas activas.</Empty>
      </Card>
    );
  }

  return (
    <Card title="Ver como un usuario">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          go.mutate();
        }}
        className="flex flex-col gap-2"
      >
        <label htmlFor="imp-user" className={LABEL}>
          Persona
        </label>
        <select id="imp-user" className={INPUT} value={userId} onChange={(e) => setUserId(e.target.value)}>
          {data.users.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name} · {user.email}
            </option>
          ))}
        </select>
        <label htmlFor="imp-reason" className={LABEL}>
          Motivo (queda en la auditoría)
        </label>
        <textarea id="imp-reason" rows={2} className={INPUT} required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} />
        {operator.role === "owner" && (
          <label className="flex items-center gap-2 text-sm text-[var(--content-ink)]">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />
            Con permiso de escritura
          </label>
        )}
        <button type="submit" className={PRIMARY} disabled={go.isPending || reason.trim().length < 5 || !userId}>
          Abrir sesión de 30 minutos
        </button>
        <p className="text-xs text-[var(--content-ink-dim)]">Se abre en otra pestaña, en el subdominio de la empresa, con una franja que lo indica.</p>
        {go.error && <p role="alert" className="text-sm text-red">{messageOf(go.error)}</p>}
      </form>
    </Card>
  );
}

/** Controles de la demostración (§7.7) sobre este cliente. */
function DemoControls({ data }: { data: TenantDetail }) {
  const can = useCan("demo");
  const id = data.tenant.id;
  const [days, setDays] = useState(7);
  const run = useAction(id, ({ action, days: n }: { action: string; days?: number }) => tenantActions.demo(id, action, n));
  const sub = data.subscription;

  if (!can || !sub) return null;

  return (
    <Card title="Controles de la demostración">
      <p className="mb-2 text-xs text-[var(--content-ink-dim)]">Mueven solo el reloj de facturación de esta empresa, no el SLA.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={SECONDARY} disabled={run.isPending} onClick={() => run.mutate({ action: "next-renewal" })}>
          {sub.status === "trialing" ? "Ir al fin de la prueba" : "Ir a la próxima renovación"}
        </button>
        {sub.status === "trialing" && (
          <button type="button" className={SECONDARY} disabled={run.isPending} onClick={() => run.mutate({ action: "end-trial" })}>
            Terminar la prueba ahora
          </button>
        )}
        {sub.status === "active" && (
          <button type="button" className={SECONDARY} disabled={run.isPending} onClick={() => run.mutate({ action: "fail-next-renewal" })}>
            Simular un pago fallido
          </button>
        )}
        <span className="flex items-center gap-1.5">
          <input
            aria-label="Días a adelantar"
            type="number"
            min={1}
            max={400}
            className={`${INPUT} w-20`}
            value={days}
            onChange={(e) => setDays(Math.max(1, Math.min(400, Number(e.target.value) || 1)))}
          />
          <button type="button" className={SECONDARY} disabled={run.isPending} onClick={() => run.mutate({ action: "advance-clock", days })}>
            Adelantar el reloj
          </button>
        </span>
      </div>
      <p role="status" className="mt-2 min-h-4 text-xs text-[var(--content-ink)]">
        {run.data ? `Resultado: ${run.data.result}.` : ""}
      </p>
      {run.error && <p role="alert" className="text-xs text-red">{messageOf(run.error)}</p>}
    </Card>
  );
}

function Notes({ data }: { data: TenantDetail }) {
  const [body, setBody] = useState("");
  const add = useAction(data.tenant.id, (text: string) => tenantActions.addNote(data.tenant.id, text));

  return (
    <Card title="Notas internas">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          add.mutate(body, { onSuccess: () => setBody("") });
        }}
        className="flex flex-col gap-2"
      >
        <label htmlFor="note" className="sr-only">
          Nota nueva
        </label>
        <textarea id="note" rows={2} className={INPUT} placeholder="Solo la ve el equipo de la plataforma" value={body} onChange={(e) => setBody(e.target.value)} />
        <button type="submit" className={SECONDARY} disabled={!body.trim() || add.isPending}>
          Agregar nota
        </button>
      </form>
      <ul className="mt-3 flex flex-col gap-2">
        {data.notes.map((note) => (
          <li key={note.id} className="rounded-lg bg-[var(--content-bg)] px-3 py-2 text-sm">
            <p className="whitespace-pre-wrap text-[var(--content-ink)]">{note.body}</p>
            <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
              {note.author} · {formatDateTime(note.at)}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
