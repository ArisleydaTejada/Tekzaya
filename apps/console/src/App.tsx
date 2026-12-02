import { platformCan, type PlatformOperator, type PlatformPermission } from "@tekzaya/shared";
import { QueryCache, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createContext, lazy, Suspense, useContext } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ApiError, getOperator, operatorKey } from "./api";
import { Shell } from "./components/Shell";
import { Loading } from "./components/ui";
import LoginPage from "./pages/LoginPage";

const OverviewPage = lazy(() => import("./pages/OverviewPage"));
const TenantsPage = lazy(() => import("./pages/TenantsPage"));
const TenantDetailPage = lazy(() => import("./pages/TenantDetailPage"));
const SubscriptionsPage = lazy(() => import("./pages/SubscriptionsPage"));
const PlansPage = lazy(() => import("./pages/PlansPage"));
const BillingPage = lazy(() => import("./pages/BillingPage"));
const AuditPage = lazy(() => import("./pages/AuditPage"));
const SystemPage = lazy(() => import("./pages/SystemPage"));
const OperatorsPage = lazy(() => import("./pages/OperatorsPage"));

const queryClient: QueryClient = new QueryClient({
  // Sesión vencida (8 h) o cerrada en otro lado: de vuelta al inicio de sesión.
  queryCache: new QueryCache({
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) queryClient.setQueryData(operatorKey, null);
    },
  }),
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
});

const OperatorContext = createContext<PlatformOperator | null>(null);

/** El operador con sesión; dentro del armazón nunca es `null`. */
export function useOperator(): PlatformOperator {
  const operator = useContext(OperatorContext);

  if (!operator) throw new Error("useOperator fuera de la sesión");

  return operator;
}

export function useCan(permission: PlatformPermission): boolean {
  return platformCan(useOperator().role, permission);
}

function Gate() {
  const { data: operator, isLoading } = useQuery({ queryKey: operatorKey, queryFn: getOperator });

  if (isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--content-bg)]">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent" aria-label="Cargando" />
      </div>
    );
  }

  if (!operator) return <LoginPage />;

  return (
    <OperatorContext.Provider value={operator}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Navigate to="/resumen" replace />} />
          <Route path="/resumen" element={<Page><OverviewPage /></Page>} />
          <Route path="/clientes" element={<Page><TenantsPage /></Page>} />
          <Route path="/clientes/:id" element={<Page><TenantDetailPage /></Page>} />
          <Route path="/suscripciones" element={<Page><SubscriptionsPage /></Page>} />
          <Route path="/planes" element={<Page><PlansPage /></Page>} />
          <Route path="/facturacion" element={<Page><BillingPage /></Page>} />
          <Route path="/auditoria" element={<Page><AuditPage /></Page>} />
          <Route path="/sistema" element={<Page><SystemPage /></Page>} />
          {platformCan(operator.role, "operators") && <Route path="/operadores" element={<Page><OperatorsPage /></Page>} />}
          <Route path="*" element={<Navigate to="/resumen" replace />} />
        </Route>
      </Routes>
    </OperatorContext.Provider>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<Loading label="Cargando la pantalla" />}>{children}</Suspense>;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Gate />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
