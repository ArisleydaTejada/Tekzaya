import {
  HEALTH_LABELS,
  type HealthLevel,
  type TenantStatus,
} from "@tekzaya/shared";
import type { ReactNode } from "react";

/**
 * Piezas comunes de la consola. Usan los tokens de la app (DESIGN.md): la
 * consola tiene que sentirse parte del mismo producto.
 */

export const INPUT =
  "w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-surface)] px-3 py-1.5 text-sm text-[var(--content-ink)] outline-none focus:border-accent focus:ring-2 focus:ring-accent/25";

export const LABEL = "mb-1 block text-xs font-medium text-[var(--content-ink-dim)]";

export const PRIMARY =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-accent-dim disabled:cursor-not-allowed disabled:opacity-60";

export const SECONDARY =
  "inline-flex whitespace-nowrap items-center justify-center gap-1.5 rounded-lg border border-[var(--content-border)] bg-[var(--content-surface)] px-3 py-1.5 text-sm font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)] disabled:cursor-not-allowed disabled:opacity-60";

export const DANGER =
  "inline-flex whitespace-nowrap items-center justify-center gap-1.5 rounded-lg border border-red/50 px-3 py-1.5 text-sm font-semibold text-red hover:bg-red/10 disabled:cursor-not-allowed disabled:opacity-60";

/** El valor de un `<select>` como uno de sus valores conocidos, sin afirmar el tipo. */
export function optionOf<T extends string>(options: readonly T[], value: string, fallback: T): T {
  return options.find((option) => option === value) ?? fallback;
}

export function PageTitle({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[var(--content-ink)]">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-[var(--content-ink-dim)]">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, children, actions, className = "" }: { title?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="font-display text-sm font-semibold text-[var(--content-ink)]">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Loading({ label = "Cargando" }: { label?: string }) {
  return <div role="status" aria-label={label} className="h-48 animate-pulse rounded-2xl bg-[var(--content-surface)]" />;
}

export function ErrorBox({ error }: { error: Error | null }) {
  return (
    <p role="alert" className="rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-[var(--content-ink)]">
      {error?.message ?? "No se pudo cargar."}
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-[var(--content-ink-dim)]">{children}</p>;
}

export const TENANT_STATUS_LABELS: Record<TenantStatus, string> = {
  trialing: "En prueba",
  active: "Activa",
  past_due: "Pago pendiente",
  suspended: "Suspendida",
  canceled: "Cancelada",
};

const STATUS_TONE: Record<TenantStatus, string> = {
  trialing: "bg-accent/12 text-accent-ink",
  active: "bg-green/12 text-green",
  past_due: "bg-amber/15 text-amber",
  suspended: "bg-red/12 text-red",
  canceled: "bg-[var(--content-bg)] text-[var(--content-ink-dim)]",
};

export function StatusBadge({ status }: { status: TenantStatus }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[status]}`}>
      {TENANT_STATUS_LABELS[status]}
    </span>
  );
}

const HEALTH_TONE: Record<HealthLevel, string> = { green: "bg-green", amber: "bg-amber", red: "bg-red" };

/** El color siempre con su texto: la salud no se lee solo por el punto. */
export function Health({ level, reasons = [] }: { level: HealthLevel; reasons?: string[] }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-[var(--content-ink)]" title={reasons.join(" · ")}>
      <span className={`h-2 w-2 rounded-full ${HEALTH_TONE[level]}`} aria-hidden="true" />
      {HEALTH_LABELS[level]}
    </span>
  );
}

const dateFormat = new Intl.DateTimeFormat("es", { day: "numeric", month: "short", year: "numeric" });

const dateTimeFormat = new Intl.DateTimeFormat("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const formatDate = (iso: string | null | undefined) => (iso ? dateFormat.format(new Date(iso)) : "—");

export const formatDateTime = (iso: string | null | undefined) => (iso ? dateTimeFormat.format(new Date(iso)) : "—");

const percent = new Intl.NumberFormat("es", { style: "percent", maximumFractionDigits: 1 });

export const formatPercent = (value: number | null) => (value === null ? "—" : percent.format(value));

/** Tabla con la cabecera fija y desplazamiento horizontal en pantallas estrechas. */
export function Table({ head, children, label, compact = false }: { head: string[]; children: ReactNode; label: string; compact?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--content-border)]">
      <table className={`w-full text-sm ${compact ? "" : "min-w-[640px]"}`} aria-label={label}>
        <thead className="bg-[var(--content-bg)]">
          <tr className="text-left text-xs text-[var(--content-ink-dim)]">
            {head.map((cell) => (
              <th key={cell} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--content-border)]">{children}</tbody>
      </table>
    </div>
  );
}

export function Td({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <td className={`px-3 py-2 text-[var(--content-ink)] ${className}`}>{children}</td>;
}
