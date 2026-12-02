import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { redeemHandoff } from "../api/auth";
import { ME_QUERY_KEY } from "../auth/AuthContext";
import { AuthCard } from "../components/AuthCard";
import { AlertIcon } from "../components/icons";

/**
 * Destino de quien inició sesión en la dirección de otra empresa: el login ya
 * comprobó su contraseña y aquí, en el subdominio correcto, el pase se cambia por
 * la sesión. Sirve una sola vez y vence a los 2 minutos.
 */
export default function ContinuarPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const redeem = useMutation({
    mutationFn: redeemHandoff,
    onSuccess: (me) => {
      queryClient.setQueryData(ME_QUERY_KEY, me);
      navigate("/tablero", { replace: true });
    },
  });

  // En modo estricto React monta dos veces; el pase no puede canjearse dos.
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
          <AlertIcon aria-hidden="true" /> {redeem.error?.message ?? "Este enlace ya no es válido."}
        </p>
        <Link
          to="/ingresar"
          replace
          className="mt-4 block rounded-lg bg-accent py-2 text-center text-sm font-semibold text-white hover:bg-accent-dim"
        >
          Iniciar sesión
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <div className="flex flex-col items-center gap-3 py-4">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent" aria-hidden="true" />
        <p role="status" className="text-sm text-[var(--content-ink)]">
          Entrando a tu empresa…
        </p>
      </div>
    </AuthCard>
  );
}
