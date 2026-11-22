import { canManageSettings, canManageUsers } from "@tekzaya/shared";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";

/** Comodidad de navegación, no seguridad: cada endpoint vuelve a comprobar permisos (spec §10.4). */
export function RequireAuth() {
  const { me, isLoading } = useAuth();
  const { pathname } = useLocation();

  if (isLoading) return <SessionCheck />;

  if (!me) return <Navigate to="/ingresar" replace />;

  // Plan SaaS F3: una empresa recién registrada empieza por el asistente.
  if (me.onboardingPending && pathname !== "/bienvenida") return <Navigate to="/bienvenida" replace />;

  return <Outlet />;
}

/**
 * Con sesión válida se va directo al tablero; se espera a saberlo para no enseñar el formulario
 * un instante. Si la cookie de acceso caducó, `getSession` la renueva antes de decidir.
 */
export function RequireGuest() {
  const { me, isLoading } = useAuth();

  if (isLoading) return <SessionCheck />;

  if (me) return <Navigate to="/tablero" replace />;

  return <Outlet />;
}

/**
 * La página pública no espera a la comprobación de sesión: es lo primero que ve
 * quien llega desde fuera y no tiene nada privado. Si resulta que hay sesión,
 * se va al tablero en cuanto se sabe.
 */
export function RedirectIfSignedIn() {
  const { me } = useAuth();

  if (me) return <Navigate to="/tablero" replace />;

  return <Outlet />;
}

function SessionCheck() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-[var(--content-bg)]">
      <span
        className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent"
        aria-label="Cargando"
      />
    </div>
  );
}

/**
 * Solo el administrador (spec §4.3). Quien llegue por la URL vuelve al tablero
 * en vez de ver una pantalla llena de 403.
 */
export function RequireAdmin() {
  const { me, isLoading } = useAuth();

  if (isLoading) return null;

  if (!me) return <Navigate to="/ingresar" replace />;

  if (me.role !== "admin") return <Navigate to="/tablero" replace />;

  return <Outlet />;
}

/** Usuarios, en cambio, lo llevan el administrador y el supervisor de RRHH. */
export function RequireUserManager() {
  const { me, isLoading } = useAuth();

  if (isLoading) return null;

  if (!me) return <Navigate to="/ingresar" replace />;

  if (!canManageUsers(me)) return <Navigate to="/tablero" replace />;

  return <Outlet />;
}

/** Configuración: el administrador y RRHH, que ve la pantalla sin la IA ni los límites. */
export function RequireSettingsManager() {
  const { me, isLoading } = useAuth();

  if (isLoading) return null;

  if (!me) return <Navigate to="/ingresar" replace />;

  if (!canManageSettings(me)) return <Navigate to="/tablero" replace />;

  return <Outlet />;
}
