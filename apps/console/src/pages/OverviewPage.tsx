import { formatCount, formatUsd, type PlatformOverview } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { generateHistory, getOverview, messageOf } from "../api";
import { useCan } from "../App";
import { AXIS, ChartCard, dayLabel, GRID, Legend, monthLabel, SERIES, shortUsd, TOOLTIP, usd } from "../components/charts";
import { Card, Empty, ErrorBox, formatDate, formatPercent, Loading, PageTitle, SECONDARY, Table, Td } from "../components/ui";

/** Consola → Resumen (plan SaaS §8.2, pantalla 1). */
export default function OverviewPage() {
  const { data, isLoading, error } = useQuery({ queryKey: ["overview"], queryFn: getOverview });

  if (isLoading) return <Loading label="Cargando el resumen" />;

  if (!data) return <ErrorBox error={error} />;

  return (
    <>
      <PageTitle title="Resumen" subtitle="Ingresos, clientes y uso de toda la plataforma. Montos en USD; el cobro es simulado." actions={<HistoryButton />} />
      <Kpis data={data} />
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <MrrChart rows={data.mrrByMonth} />
        <MovementsChart rows={data.mrrByMonth} />
        <SignupsChart rows={data.mrrByMonth} />
        <PlansChart rows={data.customersByPlan} />
        <FunnelChart rows={data.funnel} />
        <ActiveUsersChart rows={data.activeUsers} />
        <VolumeChart rows={data.volume} />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <NearLimit rows={data.nearLimit} />
        <FailedPayments rows={data.failedPayments} />
      </div>
    </>
  );
}

function HistoryButton() {
  const can = useCan("demo");
  const queryClient = useQueryClient();
  const run = useMutation({ mutationFn: generateHistory, onSuccess: () => queryClient.invalidateQueries() });

  if (!can) return null;

  return (
    <div className="flex items-center gap-2">
      {run.error && <span className="text-xs text-red">{messageOf(run.error)}</span>}
      {run.data && <span className="text-xs text-[var(--content-ink-dim)]">{run.data.tenants} empresas de ejemplo</span>}
      <button type="button" className={SECONDARY} disabled={run.isPending} onClick={() => run.mutate()}>
        {run.isPending ? "Generando…" : "Generar historial de demostración"}
      </button>
    </div>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] px-4 py-3">
      <p className="text-xs text-[var(--content-ink-dim)]">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tabular text-[var(--content-ink)]">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-[var(--content-ink-dim)]">{hint}</p>}
    </div>
  );
}

function Kpis({ data }: { data: PlatformOverview }) {
  const { kpis } = data;
  const delta = kpis.mrr - kpis.mrrPreviousMonth;

  const deltaText =
    kpis.mrrPreviousMonth > 0
      ? `${delta >= 0 ? "+" : "−"}${formatUsd(Math.abs(delta))} (${formatPercent(delta / kpis.mrrPreviousMonth)}) frente al mes pasado`
      : "Sin ingresos el mes pasado";

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Kpi label="MRR (ingreso mensual recurrente)" value={formatUsd(kpis.mrr)} hint={deltaText} />
      <Kpi label="ARR" value={formatUsd(kpis.arr)} hint="MRR × 12" />
      <Kpi label="Clientes de pago" value={formatCount(kpis.payingCustomers)} hint={`ARPA ${formatUsd(kpis.arpa)} al mes`} />
      <Kpi label="En prueba" value={formatCount(kpis.trialing)} hint={`${kpis.trialsEndingThisWeek} terminan esta semana`} />
      <Kpi label="Conversión de prueba a pago" value={formatPercent(kpis.trialConversion)} hint="Pruebas terminadas en 90 días" />
      <Kpi label="Abandono del mes" value={formatPercent(kpis.churn)} hint="Bajas / clientes al empezar el mes" />
      <Kpi label="Técnicos" value={formatCount(kpis.agents)} />
      <Kpi label="Solicitantes" value={formatCount(kpis.requesters)} />
      <Kpi label="Usuarios activos (30 días)" value={formatCount(kpis.activeUsers30)} />
    </div>
  );
}

function MrrChart({ rows }: { rows: PlatformOverview["mrrByMonth"] }) {
  return (
    <ChartCard
      title="Evolución del MRR"
      description="Ingreso mensual recurrente al cierre de cada mes, últimos 12 meses."
      table={{ head: ["Mes", "MRR"], rows: rows.map((row) => [monthLabel(row.month), formatUsd(row.mrr)]) }}
    >
      <ResponsiveContainer>
        <AreaChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="month" tickFormatter={monthLabel} {...AXIS} />
          <YAxis tickFormatter={shortUsd} width={56} {...AXIS} />
          <Tooltip {...TOOLTIP} labelFormatter={monthLabel} formatter={(value) => [usd(value), "MRR"]} />
          <Area type="monotone" dataKey="mrr" stroke={SERIES.primary} strokeWidth={2} fill={SERIES.primary} fillOpacity={0.12} />
        </AreaChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

const MOVES = [
  { key: "new", label: "Nuevo", color: SERIES.primary },
  { key: "expansion", label: "Expansión", color: SERIES.second },
  { key: "contraction", label: "Contracción", color: SERIES.third },
  { key: "churn", label: "Abandono", color: SERIES.fourth },
] as const;

/** Por qué cambia el MRR: lo que suma arriba de cero, lo que resta abajo. */
function MovementsChart({ rows }: { rows: PlatformOverview["mrrByMonth"] }) {
  return (
    <ChartCard
      title="Movimientos del MRR"
      description="Nuevo y expansión suman; contracción y abandono restan."
      table={{
        head: ["Mes", ...MOVES.map((move) => move.label)],
        rows: rows.map((row) => [monthLabel(row.month), ...MOVES.map((move) => formatUsd(row[move.key]))]),
      }}
    >
      <Legend items={MOVES.map(({ label, color }) => ({ label, color }))} />
      <ResponsiveContainer height="88%">
        <BarChart data={rows} stackOffset="sign" margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="month" tickFormatter={monthLabel} {...AXIS} />
          <YAxis tickFormatter={shortUsd} width={56} {...AXIS} />
          <ReferenceLine y={0} stroke="var(--chart-axis)" />
          <Tooltip {...TOOLTIP} labelFormatter={monthLabel} formatter={(value, name) => [usd(value), MOVES.find((m) => m.key === name)?.label ?? name]} />
          {MOVES.map((move) => (
            <Bar key={move.key} dataKey={move.key} stackId="mrr" fill={move.color} stroke="var(--content-surface)" strokeWidth={1} maxBarSize={28} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

function SignupsChart({ rows }: { rows: PlatformOverview["mrrByMonth"] }) {
  const series = [
    { key: "signups", label: "Altas", color: SERIES.primary },
    { key: "cancellations", label: "Bajas", color: SERIES.fourth },
  ] as const;

  return (
    <ChartCard
      title="Altas y bajas por mes"
      description="Clientes que empezaron a pagar y clientes que dejaron de pagar."
      table={{ head: ["Mes", "Altas", "Bajas"], rows: rows.map((row) => [monthLabel(row.month), row.signups, row.cancellations]) }}
    >
      <Legend items={series.map(({ label, color }) => ({ label, color }))} />
      <ResponsiveContainer height="88%">
        <BarChart data={rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }} barGap={2}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="month" tickFormatter={monthLabel} {...AXIS} />
          <YAxis allowDecimals={false} width={32} {...AXIS} />
          <Tooltip {...TOOLTIP} labelFormatter={monthLabel} formatter={(value, name) => [value, series.find((s) => s.key === name)?.label ?? name]} />
          {series.map((item) => (
            <Bar key={item.key} dataKey={item.key} fill={item.color} radius={[4, 4, 0, 0]} maxBarSize={16} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

function PlansChart({ rows }: { rows: PlatformOverview["customersByPlan"] }) {
  return (
    <ChartCard
      title="Clientes por plan"
      description="Empresas activas, en prueba o con un pago pendiente."
      table={{ head: ["Plan", "Clientes"], rows: rows.map((row) => [row.plan, row.customers]) }}
    >
      <ResponsiveContainer>
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, left: 8, bottom: 0 }}>
          <CartesianGrid {...GRID} horizontal={false} vertical />
          <XAxis type="number" allowDecimals={false} {...AXIS} />
          <YAxis type="category" dataKey="plan" width={90} {...AXIS} />
          <Tooltip {...TOOLTIP} formatter={(value) => [value, "Clientes"]} />
          <Bar dataKey="customers" fill={SERIES.primary} radius={[0, 4, 4, 0]} maxBarSize={24} label={{ position: "right", fontSize: 11, fill: "var(--content-ink)" }} />
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

function FunnelChart({ rows }: { rows: PlatformOverview["funnel"] }) {
  const first = rows[0]?.tenants ?? 0;
  const withShare = rows.map((row) => ({ ...row, share: first ? row.tenants / first : 0 }));

  return (
    <ChartCard
      title="Embudo de la prueba"
      description="Empresas registradas en los últimos 90 días y hasta dónde llegaron."
      table={{ head: ["Paso", "Empresas", "Del total"], rows: withShare.map((row) => [row.step, row.tenants, formatPercent(row.share)]) }}
    >
      <ResponsiveContainer>
        <BarChart data={withShare} layout="vertical" margin={{ top: 4, right: 40, left: 8, bottom: 0 }}>
          <CartesianGrid {...GRID} horizontal={false} vertical />
          <XAxis type="number" allowDecimals={false} {...AXIS} />
          <YAxis type="category" dataKey="step" width={130} {...AXIS} />
          <Tooltip {...TOOLTIP} formatter={(value) => [value, "Empresas"]} />
          <Bar dataKey="tenants" fill={SERIES.primary} radius={[0, 4, 4, 0]} maxBarSize={24} label={{ position: "right", fontSize: 11, fill: "var(--content-ink)" }} />
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

function ActiveUsersChart({ rows }: { rows: PlatformOverview["activeUsers"] }) {
  const series = [
    { key: "monthly", label: "Activos en 30 días", color: SERIES.primary },
    { key: "daily", label: "Activos ese día", color: SERIES.second },
  ] as const;

  return (
    <ChartCard
      title="Usuarios activos"
      description="Personas que entraron, sumando todas las empresas. Últimos 30 días."
      table={{ head: ["Día", "Ese día", "En 30 días"], rows: rows.map((row) => [dayLabel(row.day), row.daily, row.monthly]) }}
    >
      {rows.length ? (
        <>
          <Legend items={series.map(({ label, color }) => ({ label, color }))} />
          <ResponsiveContainer height="88%">
            <LineChart data={rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="day" tickFormatter={dayLabel} minTickGap={24} {...AXIS} />
              <YAxis allowDecimals={false} width={40} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={dayLabel} formatter={(value, name) => [value, series.find((s) => s.key === name)?.label ?? name]} />
              {series.map((item) => (
                <Line key={item.key} type="monotone" dataKey={item.key} stroke={item.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </>
      ) : (
        <Empty>Aún no hay instantáneas de uso. Se toman cada noche; también desde Sistema.</Empty>
      )}
    </ChartCard>
  );
}

function VolumeChart({ rows }: { rows: PlatformOverview["volume"] }) {
  const series = [
    { key: "tickets", label: "Tickets", color: SERIES.primary },
    { key: "workOrders", label: "Órdenes de trabajo", color: SERIES.second },
  ] as const;

  return (
    <ChartCard
      title="Tickets y órdenes de trabajo por semana"
      description="Actividad total, y cuánto se usa cada parte del producto. Últimas 12 semanas."
      table={{ head: ["Semana del", "Tickets", "Órdenes"], rows: rows.map((row) => [dayLabel(row.week), row.tickets, row.workOrders]) }}
    >
      {rows.length ? (
        <>
          <Legend items={series.map(({ label, color }) => ({ label, color }))} />
          <ResponsiveContainer height="88%">
            <LineChart data={rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="week" tickFormatter={dayLabel} {...AXIS} />
              <YAxis allowDecimals={false} width={40} {...AXIS} />
              <Tooltip {...TOOLTIP} labelFormatter={(value) => `Semana del ${dayLabel(value)}`} formatter={(value, name) => [value, series.find((s) => s.key === name)?.label ?? name]} />
              {series.map((item) => (
                <Line key={item.key} type="monotone" dataKey={item.key} stroke={item.color} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </>
      ) : (
        <Empty>Aún no hay instantáneas de uso.</Empty>
      )}
    </ChartCard>
  );
}

function NearLimit({ rows }: { rows: PlatformOverview["nearLimit"] }) {
  return (
    <Card title="Clientes cerca del límite">
      {rows.length ? (
        <Table compact label="Clientes cerca del límite" head={["Empresa", "Límite", "Uso"]}>
          {rows.map((row) => (
            <tr key={`${row.tenantId}-${row.label}`}>
              <Td>
                <Link to={`/clientes/${row.tenantId}`} className="font-medium text-accent-ink hover:underline">
                  {row.name}
                </Link>
              </Td>
              <Td>{row.label}</Td>
              <Td className="w-56">
                <div className="flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--content-bg)]">
                    <div className={`h-full rounded-full ${row.used >= row.limit ? "bg-red" : "bg-amber"}`} style={{ width: `${Math.min(100, (row.used / row.limit) * 100)}%` }} />
                  </div>
                  <span className="whitespace-nowrap text-xs tabular">
                    {formatCount(row.used)} / {formatCount(row.limit)}
                  </span>
                </div>
              </Td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>Ningún cliente pasa del 80 % de un límite. Son oportunidades de mejora de plan cuando aparezcan.</Empty>
      )}
    </Card>
  );
}

function FailedPayments({ rows }: { rows: PlatformOverview["failedPayments"] }) {
  return (
    <Card title="Pagos fallidos">
      {rows.length ? (
        <Table compact label="Pagos fallidos" head={["Empresa", "Factura", "Importe", "Fecha"]}>
          {rows.map((row) => (
            <tr key={`${row.tenantId}-${row.invoice}`}>
              <Td>
                <Link to={`/clientes/${row.tenantId}`} className="font-medium text-accent-ink hover:underline">
                  {row.name}
                </Link>
              </Td>
              <Td className="tabular">{row.invoice}</Td>
              <Td className="tabular">{formatUsd(row.total)}</Td>
              <Td>{formatDate(row.issuedAt)}</Td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>No hay cobros pendientes.</Empty>
      )}
    </Card>
  );
}
