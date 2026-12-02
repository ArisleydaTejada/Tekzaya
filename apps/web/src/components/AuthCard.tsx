import type { ReactNode } from "react";
import { LogoLockup } from "./Logo";

/** El marco de las pantallas sueltas: registro, verificación y buscar mi espacio. */
export function AuthCard({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--content-bg)] px-4 py-10">
      <div className={`w-full ${wide ? "max-w-md" : "max-w-sm"}`}>
        <LogoLockup className="mx-auto mb-6 h-9 w-auto object-contain" />
        <div className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-6">{children}</div>
      </div>
    </main>
  );
}

export const INPUT_CLASS =
  "w-full rounded-lg border border-[var(--field-border)] bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] outline-none focus:border-accent focus:ring-2 focus:ring-accent/25";

export const LABEL_CLASS = "mb-1.5 mt-4 block text-xs font-medium text-[var(--content-ink-dim)]";

/**
 * El dominio de la plataforma sin el subdominio de la empresa:
 * `acme.localhost:5173` → `localhost:5173`, `app.tekzaya.com` → `tekzaya.com`.
 */
export function platformHost(): string {
  const { host } = window.location;
  const parts = host.split(".");

  if (/^[^.]+\.localhost(:\d+)?$/.test(host)) return parts.slice(1).join(".");

  if (parts.length > 2) return parts.slice(1).join(".");

  return host;
}
