import { AnimatePresence, motion } from "motion/react";
import { Suspense, useEffect, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { PAY_PATH, PLAN_PATH } from "../../auth/plan";
import { Modal } from "../Modal";
import { SidebarContent } from "./Sidebar";
import { Topbar } from "./Topbar";

export function AppShell() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  /*
   * Atajos de teclado (la lista completa sale con "?"). Las letras se ignoran mientras se
   * escribe en un campo o con una tecla modificadora, para no robarle letras a nadie;
   * Ctrl+K funciona en cualquier sitio, como en la mayoría de herramientas.
   */
  useEffect(() => {
    const focusSearch = () => {
      const field = document.getElementById("buscar-global");

      if (field) field.focus();
      else navigate("/tickets");
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        focusSearch();

        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;

      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [role=dialog]"))) return;

      if (event.key === "/") {
        event.preventDefault();
        focusSearch();
      } else if (event.key === "n") {
        event.preventDefault();
        navigate("/tickets/nuevo");
      } else if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (event.key === "j" || event.key === "k") {
        // Recorre las filas marcadas con data-nav-row (tickets, activos, órdenes); Enter abre la enfocada.
        const rows = [...document.querySelectorAll<HTMLElement>("[data-nav-row]")].filter((row) => row.offsetParent !== null);

        if (!rows.length) return;
        event.preventDefault();
        const index = rows.findIndex((row) => row === document.activeElement);
        const next = index === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, index + (event.key === "j" ? 1 : -1)));
        rows[next]!.focus();
        rows[next]!.scrollIntoView({ block: "nearest" });
      }
    };

    document.addEventListener("keydown", onKey);

    return () => document.removeEventListener("keydown", onKey);
  }, [navigate]);

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--content-bg)]">
      <ImpersonationBar />
      <div className="flex min-h-0 flex-1">
      {/* Con teclado, el primer Tab salta el menú entero y va directo al contenido. */}
      <a
        href="#contenido"
        className="sr-only z-[60] rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Saltar al contenido
      </a>
      {/* La barra de escritorio. Sigue al tema: clara con el claro, oscura con
          el oscuro, al contrario que el resto del cromo "instrumento". */}
      <aside
        className={`relative hidden shrink-0 border-r border-[var(--rail-bezel)] bg-[var(--rail-bg)] lg:block ${
          collapsed ? "w-[72px]" : "w-64"
        }`}
      >
        {/* El logo abre la barra y el icono del panel la cierra, en su cabecera y no en un tirador flotante. */}
        <div className="sticky top-0 h-dvh">
          <SidebarContent collapsed={collapsed} onToggle={() => setCollapsed((v) => !v)} />
        </div>
      </aside>

      {/* Mobile drawer */}
      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.button
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-40 bg-black/50 lg:hidden"
              onClick={() => setDrawerOpen(false)}
              aria-label="Cerrar menú"
            />
            <motion.aside
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ type: "spring", stiffness: 320, damping: 34 }}
              className="fixed inset-y-0 left-0 z-50 w-64 bg-[var(--rail-bg)] lg:hidden"
            >
              {/* En móvil no hay rail estrecho: el mismo icono cierra el cajón. */}
              <SidebarContent collapsed={false} onToggle={() => setDrawerOpen(false)} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onMenuClick={() => setDrawerOpen(true)} />
        <Modal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="Atajos de teclado">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-sm">
            {SHORTCUTS.map(([keys, action]) => (
              <div key={action} className="contents">
                <dt>
                  {keys.map((key) => (
                    <kbd
                      key={key}
                      className="mr-1 rounded border border-[var(--field-border)] bg-[var(--content-bg)] px-1.5 py-0.5 font-display text-xs text-[var(--content-ink)]"
                    >
                      {key}
                    </kbd>
                  ))}
                </dt>
                <dd className="text-[var(--content-ink)]">{action}</dd>
              </div>
            ))}
          </dl>
        </Modal>
        <main id="contenido" tabIndex={-1} className="flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8">
          <BillingNotice />
          <PasswordExpiredNotice />
          <div key={pathname} className="page-enter">
            {/* Cada página baja su propio código la primera vez: mientras tanto, el
                armazón se queda y solo el contenido muestra su esqueleto. */}
            <Suspense fallback={<PageSkeleton />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>
      </div>
    </div>
  );
}

const timeFormat = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit" });

/**
 * Plan SaaS F5 (§8.4): un operador de la plataforma está viendo la app como esta
 * persona. La franja no se puede cerrar: siempre se sabe en qué sesión se está.
 */
function ImpersonationBar() {
  const { me, logout } = useAuth();
  const imp = me?.impersonation;

  if (!me || !imp) return null;

  return (
    <div role="status" className="sticky top-0 z-[70] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-[#7a4100] px-4 py-1.5 text-sm font-medium text-white">
      <span>
        Estás viendo Tekzaya como {me.name}
        {me.tenant ? ` (${me.tenant.name})` : ""} · {imp.readOnly ? "solo lectura" : "con escritura"} · hasta las{" "}
        {timeFormat.format(new Date(imp.expiresAt))}
      </span>
      <button type="button" onClick={logout} className="rounded-md bg-white/20 px-2 py-0.5 font-semibold hover:bg-white/30">
        Salir
      </button>
    </div>
  );
}

/** La forma de una página cualquiera (título, subtítulo y bloque) mientras llega su código. */
function PageSkeleton() {
  return (
    <div role="status" aria-label="Cargando la página" className="animate-pulse">
      <div className="h-8 w-56 rounded-lg bg-[var(--content-border)]" />
      <div className="mt-3 h-4 w-80 max-w-full rounded-lg bg-[var(--content-border)]" />
      <div className="mt-8 h-72 rounded-2xl bg-[var(--content-surface)]" />
    </div>
  );
}

const SHORTCUTS: [string[], string][] = [
  [["/"], "Buscar tickets; escribe TK-, ACT-, OT- o REP- y un número para ir directo"],
  [["Ctrl", "K"], "Buscar desde cualquier sitio, también dentro de un campo"],
  [["n"], "Nuevo ticket"],
  [["j"], "Siguiente fila de la lista"],
  [["k"], "Fila anterior"],
  [["Enter"], "Abrir la fila enfocada"],
  [["?"], "Ver esta lista"],
];

const noticeDate = new Intl.DateTimeFormat("es", { day: "numeric", month: "long" });

/**
 * Plan SaaS F4 (§7.6): el aviso fijo del impago. Al administrador desde el primer
 * día; a todos cuando la cuenta pasa a solo lectura. En Plan y facturación ya se
 * ve el detalle, así que ahí no se repite.
 */
function BillingNotice() {
  const { me } = useAuth();
  const { pathname } = useLocation();
  const state = me?.billing;

  if (!me || !state || pathname === PLAN_PATH || pathname === PAY_PATH) return null;
  const isAdmin = me.role === "admin";

  const pay = isAdmin ? (
    <Link to={PLAN_PATH} className="font-semibold text-accent-ink underline-offset-2 hover:underline">
      Ir a Plan y facturación
    </Link>
  ) : null;

  const daysLeft = state.trialEndsAt ? Math.ceil((Date.parse(state.trialEndsAt) - Date.parse(state.now)) / 86_400_000) : null;

  let message: string | null = null;
  let tone = "border-amber/40 bg-amber/10";

  if (state.phase === "read_only") {
    tone = "border-red/40 bg-red/10";
    message = isAdmin
      ? "Tu empresa está en solo lectura por un pago pendiente: nadie puede crear ni cambiar nada hasta que se pague."
      : "Tu empresa está en solo lectura por un pago pendiente: puedes ver y exportar, pero no crear ni cambiar nada. Avísale a tu administrador.";
  } else if (state.phase === "grace" && isAdmin) {
    message = state.readOnlyAt
      ? `Hay un pago pendiente. Desde el ${noticeDate.format(new Date(state.readOnlyAt))} la cuenta quedará en solo lectura.`
      : "Hay un pago pendiente.";
  } else if (state.phase === "suspended" && isAdmin) {
    tone = "border-red/40 bg-red/10";
    message = "El acceso de tu empresa está suspendido: solo los administradores entran.";
  } else if (state.overLimitSince) {
    tone = "border-red/40 bg-red/10";
    message = isAdmin
      ? "Tu empresa usa más de lo que permite su plan y está en solo lectura. Desactiva técnicos o áreas, da de baja activos o pausa preventivos hasta quedar dentro del plan, o mejóralo."
      : "Tu empresa usa más de lo que permite su plan y está en solo lectura: puedes ver y exportar, pero no crear ni cambiar nada. Avísale a tu administrador.";
  } else if (state.downgradeGraceUntil && isAdmin) {
    message = `Tu plan nuevo permite menos de lo que usas. Ajústate antes del ${noticeDate.format(new Date(state.downgradeGraceUntil))} o la cuenta quedará en solo lectura.`;
  } else if (isAdmin && daysLeft !== null && daysLeft <= 3) {
    message = `Tu prueba gratis termina el ${noticeDate.format(new Date(state.trialEndsAt!))}.`;
  }

  if (!message) return null;

  return (
    <p role="status" className={`mb-4 rounded-lg border px-4 py-2 text-sm text-[var(--content-ink)] ${tone}`}>
      {message} {pay}
    </p>
  );
}

/** Plan SaaS F3: la contraseña pasó la caducidad que fijó la empresa. */
function PasswordExpiredNotice() {
  const { me } = useAuth();
  const { pathname } = useLocation();

  if (!me?.passwordExpired || pathname === "/perfil") return null;

  return (
    <p role="status" className="mb-4 rounded-lg border border-amber/40 bg-amber/10 px-4 py-2 text-sm text-[var(--content-ink)]">
      Tu contraseña venció según la política de tu empresa.{" "}
      <Link to="/perfil" className="font-semibold text-accent-ink underline-offset-2 hover:underline">
        Cámbiala en tu perfil
      </Link>
      .
    </p>
  );
}
