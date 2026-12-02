import { PLATFORM_ROLE_LABELS, platformCan } from "@tekzaya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { logout, operatorKey } from "../api";
import { useOperator } from "../App";

/**
 * El armazón de la consola: la barra oscura de la app (DESIGN.md, "instrument
 * panel") con las 8 pantallas de §8.2, y el contenido sobre el lienzo claro.
 */

const NAV = [
  { to: "/resumen", label: "Resumen" },
  { to: "/clientes", label: "Clientes" },
  { to: "/suscripciones", label: "Suscripciones" },
  { to: "/planes", label: "Planes" },
  { to: "/facturacion", label: "Facturación" },
  { to: "/auditoria", label: "Auditoría" },
  { to: "/sistema", label: "Sistema" },
] as const;

export function Shell() {
  const operator = useOperator();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const out = useMutation({ mutationFn: logout, onSettled: () => queryClient.setQueryData(operatorKey, null) });
  const items = platformCan(operator.role, "operators") ? [...NAV, { to: "/operadores", label: "Operadores" }] : NAV;

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--content-bg)] font-body lg:flex-row">
      <a
        href="#contenido"
        className="sr-only z-50 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Saltar al contenido
      </a>
      <aside className="shrink-0 bg-panel text-panel-ink lg:sticky lg:top-0 lg:h-dvh lg:w-60">
        <div className="flex items-center justify-between gap-2 px-4 py-4">
          <div className="flex items-center gap-2.5">
            <img src="/logo-icon.png" alt="" className="h-7 w-7" />
            <div>
              <p className="font-display text-sm font-semibold leading-tight">Tekzaya</p>
              <p className="text-[11px] uppercase tracking-[0.14em] text-panel-ink-dim">Consola</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            aria-controls="menu-consola"
            className="rounded-lg px-2 py-1 text-sm text-panel-ink-dim hover:text-panel-ink lg:hidden"
          >
            Menú
          </button>
        </div>
        <nav id="menu-consola" aria-label="Consola" className={`${open ? "block" : "hidden"} px-2 pb-3 lg:block`}>
          <ul className="flex flex-col gap-0.5">
            {items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  onClick={() => setOpen(false)}
                  className={({ isActive }) =>
                    `block rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      isActive ? "bg-panel-surface-2 text-panel-ink" : "text-panel-ink-dim hover:bg-panel-surface-2/60 hover:text-panel-ink"
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
          <div className="mt-4 border-t border-panel-bezel px-3 pt-3 text-xs lg:absolute lg:bottom-0 lg:left-0 lg:right-0 lg:mx-2 lg:pb-4">
            <p className="font-medium text-panel-ink">{operator.name}</p>
            <p className="text-panel-ink-dim">
              {operator.email} · {PLATFORM_ROLE_LABELS[operator.role]}
            </p>
            <button type="button" onClick={() => out.mutate()} className="mt-2 font-semibold text-accent-soft hover:underline">
              Cerrar sesión
            </button>
          </div>
        </nav>
      </aside>
      <main id="contenido" tabIndex={-1} className="min-w-0 flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8">
        <Outlet />
      </main>
    </div>
  );
}
