import { AppToaster } from "./components/AppToaster";
import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import {
  RequireAdmin,
  RequireAuth,
  RequireGuest,
  RequireSettingsManager,
  RequireUserManager,
} from "./auth/RequireAuth";
import { lazy, Suspense } from "react";
import AccessLinkPage from "./pages/AccessLinkPage";
import EncontrarPage from "./pages/EncontrarPage";
import RegistroPage from "./pages/RegistroPage";
import VerificarPage from "./pages/VerificarPage";
import ContinuarPage from "./pages/ContinuarPage";
import SuplantarPage from "./pages/SuplantarPage";
import LoginPage from "./pages/LoginPage";
import { RealtimeProvider } from "./realtime/RealtimeContext";
import { ThemeProvider } from "./theme/ThemeContext";
import { RequireFeature } from "./components/PlanLocked";
import { handlePlanError } from "./lib/planErrors";

/*
 * La página pública, el login y los enlaces de acceso van en el paquete
 * inicial; la aplicación se baja al entrar en ella. Quien llega a "/" desde un
 * buscador no descarga gráficas, tableros ni el editor de reportes.
 */
const AppShell = lazy(() => import("./components/shell/AppShell").then((module) => ({ default: module.AppShell })));

const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const BienvenidaPage = lazy(() => import("./pages/BienvenidaPage"));

const TicketsPage = lazy(() => import("./pages/TicketsPage"));

const CreateTicketPage = lazy(() => import("./pages/CreateTicketPage"));

const TicketDetailPage = lazy(() => import("./pages/TicketDetailPage"));

const AdministracionPage = lazy(() => import("./pages/AdministracionPage"));

const PerfilPage = lazy(() => import("./pages/PerfilPage"));

const ActivosPage = lazy(() => import("./pages/ActivosPage"));

const ActivoDetailPage = lazy(() => import("./pages/ActivoDetailPage"));

const OrdenesPage = lazy(() => import("./pages/OrdenesPage"));

const OrdenDetailPage = lazy(() => import("./pages/OrdenDetailPage"));

const RepuestosPage = lazy(() => import("./pages/RepuestosPage"));

const RepuestoDetailPage = lazy(() => import("./pages/RepuestoDetailPage"));

const PreventivosPage = lazy(() => import("./pages/PreventivosPage"));

const MantenimientoPage = lazy(() => import("./pages/MantenimientoPage"));

const ReportesPage = lazy(() => import("./pages/ReportesPage"));

const PagarPage = lazy(() => import("./pages/PagarPage"));

/** Mientras baja el armazón de la aplicación, el fondo del tema y nada más: dura un instante. */
function AppLoading() {
  return <div role="status" aria-label="Cargando" className="min-h-dvh bg-[var(--content-bg)]" />;
}

const queryClient: QueryClient = new QueryClient({
  // Plan SaaS F2: un límite del plan, en cualquier pantalla, ofrece el camino para mejorarlo.
  mutationCache: new MutationCache({ onError: (error) => handlePlanError(error, queryClient) }),
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      {/* La regla de CSS no alcanza a las animaciones de `motion`: esto las apaga con "reducir movimiento". */}
      <MotionConfig reducedMotion="user">
        <ThemeProvider>
          <BrowserRouter>
            <AuthProvider>
              {/* Un solo socket para toda la sesión; de él viven la campana y los listados. */}
              <RealtimeProvider>
                <AppToaster />
                <Suspense fallback={<AppLoading />}>
                <Routes>
                  {/* Con sesión abierta, la página pública y el login llevan al tablero. */}
                  {/* La página pública vive aparte (apps/landing, plan SaaS F6): la raíz de la
                      app de cada empresa es su inicio de sesión, o el tablero si ya hay sesión. */}
                  <Route path="/" element={<Navigate to="/ingresar" replace />} />
                  <Route element={<RequireGuest />}>
                    <Route path="/ingresar" element={<LoginPage />} />
                  </Route>
                  {/* Enlaces que reparte el administrador; se abren sin sesión. */}
                  <Route path="/invitacion" element={<AccessLinkPage purpose="invite" />} />
                  <Route path="/restablecer" element={<AccessLinkPage purpose="reset" />} />
                  {/* Plan SaaS F3: registro de empresas y búsqueda del espacio propio. */}
                  <Route path="/registro" element={<RegistroPage />} />
                  <Route path="/verificar" element={<VerificarPage />} />
                  <Route path="/encontrar" element={<EncontrarPage />} />
                  {/* Plan SaaS F5: la consola de plataforma entra como una persona (§8.4). */}
                  <Route path="/suplantar" element={<SuplantarPage />} />
                  <Route path="/continuar" element={<ContinuarPage />} />
                  <Route element={<RequireAuth />}>
                    <Route element={<AppShell />}>
                      <Route path="/tablero" element={<DashboardPage />} />
                      <Route path="/bienvenida" element={<BienvenidaPage />} />
                      <Route path="/tickets" element={<TicketsPage />} />
                      <Route path="/tickets/nuevo" element={<CreateTicketPage />} />
                      <Route path="/tickets/:number" element={<TicketDetailPage />} />
                      <Route path="/perfil" element={<PerfilPage />} />
                      {/* Módulo 2. Todos entran: cada uno ve los equipos que le tocan. */}
                      <Route path="/activos" element={<ActivosPage />} />
                      <Route path="/activos/:number" element={<ActivoDetailPage />} />
                      {/* Las ve el área que mantiene el equipo; al resto la API le da 404. */}
                      <Route path="/ordenes" element={<OrdenesPage />} />
                      <Route path="/ordenes/:number" element={<OrdenDetailPage />} />
                      {/* Plan SaaS F2: el inventario es del plan Profesional en adelante. */}
                      <Route
                        element={
                          <RequireFeature
                            feature="spareParts"
                            description="Lleva el stock de repuestos, cárgalos a las órdenes de trabajo y recibe avisos cuando bajan del mínimo."
                          />
                        }
                      >
                        <Route path="/repuestos" element={<RepuestosPage />} />
                        <Route path="/repuestos/:number" element={<RepuestoDetailPage />} />
                      </Route>
                      <Route path="/preventivos" element={<PreventivosPage />} />
                      <Route path="/mantenimiento" element={<MantenimientoPage />} />
                      {/* Usuarios y configuración los llevan el administrador y RRHH;
                          áreas, solo el administrador (spec §4.3). */}
                      <Route element={<RequireUserManager />}>
                        <Route
                          path="/administracion"
                          element={<Navigate to="/administracion/usuarios" replace />}
                        />
                        <Route path="/administracion/usuarios" element={<AdministracionPage />} />
                      </Route>
                      <Route element={<RequireSettingsManager />}>
                        <Route
                          path="/administracion/configuracion"
                          element={<AdministracionPage tab="configuracion" />}
                        />
                      </Route>
                      <Route element={<RequireAdmin />}>
                        <Route path="/administracion/:tab" element={<AdministracionPage />} />
                        {/* Plan SaaS F4: la página de pago simulado. */}
                        <Route path="/facturacion/pagar" element={<PagarPage />} />
                      </Route>
                      <Route path="/reportes" element={<ReportesPage />} />
                    </Route>
                  </Route>
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                </Suspense>
              </RealtimeProvider>
            </AuthProvider>
          </BrowserRouter>
        </ThemeProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
