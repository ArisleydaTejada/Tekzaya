import { ShieldIcon } from "./icons";

/**
 * El aviso de que el cobro es simulado (plan SaaS §7.2), en todas las pantallas
 * de facturación. Va fijo abajo: se ve mientras se elige el plan o se escribe
 * la tarjeta, sin empujar el contenido.
 */
export function DemoModeNotice() {
  return (
    <div className="pointer-events-none sticky bottom-4 z-20 mt-6 flex justify-center">
      <p
        role="note"
        className="pointer-events-auto flex max-w-2xl items-start gap-3 rounded-xl border border-amber/40 bg-[var(--content-surface)] px-4 py-3 text-sm text-[var(--content-ink)] shadow-lg shadow-black/10"
      >
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-amber/15 text-amber">
          <ShieldIcon className="h-4 w-4" aria-hidden="true" />
        </span>
        <span>
          <span className="font-semibold">Modo de prueba.</span> Los pagos son simulados: no se cobra dinero real y de la
          tarjeta solo se guardan la marca y los últimos 4 dígitos. Las facturas no tienen validez fiscal.
        </span>
      </p>
    </div>
  );
}
