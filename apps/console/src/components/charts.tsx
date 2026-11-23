import { formatUsd } from "@tekzaya/shared";
import type { ReactNode } from "react";

/**
 * Gráficas de la consola. Colores: la rampa categórica validada de la app
 * (`--chart-cat-*`, ver DESIGN.md), asignada siempre en el mismo orden; los
 * rojos, ámbar y verdes quedan para los estados. Cada gráfica trae su tabla.
 */

export const SERIES = {
  primary: "var(--chart-cat-1)",
  second: "var(--chart-cat-4)",
  third: "var(--chart-cat-5)",
  fourth: "var(--chart-cat-3)",
};

export const AXIS = { stroke: "var(--chart-axis)", fontSize: 11, tickLine: false, axisLine: false } as const;

export const GRID = { stroke: "var(--chart-grid)", strokeDasharray: "0", vertical: false } as const;

export const TOOLTIP = {
  contentStyle: {
    background: "var(--content-surface)",
    border: "1px solid var(--content-border)",
    borderRadius: 10,
    fontSize: 12,
    color: "var(--content-ink)",
  },
  labelStyle: { color: "var(--content-ink)", fontWeight: 600 },
  cursor: { fill: "var(--content-bg)" },
} as const;

/** Montos en el eje: `$1,2 k` en vez de `$1.230`, para que quepan. */
export function shortUsd(cents: number): string {
  const value = Math.abs(cents / 100);
  const sign = cents < 0 ? "−" : "";

  if (value >= 1000) return `${sign}$${(value / 1000).toLocaleString("es", { maximumFractionDigits: 1 })} k`;

  return `${sign}$${value.toLocaleString("es", { maximumFractionDigits: 0 })}`;
}

/** Lo que Recharts pasa a un `formatter`: un valor o, en series de rango, un par. */
export type ChartValue = number | string | readonly (number | string)[] | undefined;

export const usd = (value: ChartValue) => formatUsd(Number(value));

const monthFormat = new Intl.DateTimeFormat("es", { month: "short", year: "2-digit", timeZone: "UTC" });

const dayFormat = new Intl.DateTimeFormat("es", { day: "numeric", month: "short", timeZone: "UTC" });

export const monthLabel = (month: ReactNode) => monthFormat.format(new Date(`${String(month)}-01T00:00:00Z`));

export const dayLabel = (day: ReactNode) => dayFormat.format(new Date(`${String(day)}T00:00:00Z`));

/** Leyenda propia: en texto con tinta normal y una muestra de color al lado. */
export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--content-ink-dim)]">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Una gráfica con su título y, debajo, los mismos números en tabla: el lector de
 * pantalla y quien prefiera cifras exactas no dependen del dibujo.
 */
export function ChartCard({
  title,
  description,
  children,
  table,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  table: { head: string[]; rows: (string | number)[][] };
}) {
  return (
    <section className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4">
      <h2 className="font-display text-sm font-semibold text-[var(--content-ink)]">{title}</h2>
      {description && <p className="mb-2 text-xs text-[var(--content-ink-dim)]">{description}</p>}
      <div className="h-56" aria-hidden="true">
        {children}
      </div>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]">Ver los datos</summary>
        <div className="mt-2 max-h-56 overflow-auto">
          <table className="w-full text-left">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="text-[var(--content-ink-dim)]">
                {table.head.map((cell) => (
                  <th key={cell} scope="col" className="py-1 pr-3 font-medium">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, i) => (
                <tr key={i} className="border-t border-[var(--content-border)]">
                  {row.map((cell, j) => (
                    <td key={j} className="py-1 pr-3 tabular text-[var(--content-ink)]">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
