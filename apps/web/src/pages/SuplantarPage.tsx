import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { redeemImpersonation } from "../api/auth";
import { ME_QUERY_KEY } from "../auth/AuthContext";
import { AuthCard } from "../components/AuthCard";
import { AlertIcon } from "../components/icons";

/**
 * Destino del enlace de suplantación de la consola (plan SaaS §8.4). Se abre en
 * el subdominio de la empresa y se cambia por una sesión de 30 minutos como esa
 * persona. Sirve una sola vez.
 */
export default function SuplantarPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const redeem = useMutation({
    mutationFn: redeemImpersonation,
    onSuccess: (me) => {
      queryClient.setQueryData(ME_QUERY_KEY, me);
      navigate("/tablero", { replace: true });
    },
  });

  // En modo estricto React monta dos veces; el enlace no puede canjearse dos.
  const sent = useRef(false);
  const { mutate } = redeem;

  useEffect(() => {
    if (sent.current || !token) return;
    sent.current = true;
    mutate(token);
  }, [token, mutate]);

  if (!token || redeem.isError) {
    return (
      <AuthCard>
        <p className="flex items-center justify-center gap-1.5 text-sm font-medium text-red">
          <AlertIcon aria-hidden="true" /> {redeem.error?.message ?? "Este enlace de acceso ya no es válido."}
        </p>
        <p className="mt-2 text-center text-xs text-[var(--content-ink-dim)]">
          Los enlaces de la consola vencen a los 2 minutos y sirven una sola vez. Pide otro desde la ficha del cliente.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <div className="flex flex-col items-center gap-3 py-4">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent" aria-hidden="true" />
        <p role="status" className="text-sm text-[var(--content-ink)]">
          Abriendo la cuenta…
        </p>
      </div>
    </AuthCard>
  );
}
