import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { verifySignup } from "../api/access";
import { ME_QUERY_KEY } from "../auth/AuthContext";
import { AuthCard } from "../components/AuthCard";
import { AlertIcon } from "../components/icons";

/**
 * Destino del enlace de verificación (plan SaaS §5.4). Se abre ya en el
 * subdominio de la empresa: al confirmar, la sesión queda en ese host y el
 * administrador entra directo al asistente de bienvenida.
 */
export default function VerificarPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const verify = useMutation({
    mutationFn: verifySignup,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
      navigate("/bienvenida", { replace: true });
    },
  });

  // El enlace sirve una vez: en modo estricto React monta dos veces y no puede pedirse dos.
  const sent = useRef(false);
  const { mutate } = verify;

  useEffect(() => {
    if (sent.current || !token) return;
    sent.current = true;
    mutate(token);
  }, [token, mutate]);

  if (!token || verify.isError) {
    return (
      <AuthCard>
        <p className="flex items-center justify-center gap-1.5 text-sm font-medium text-red">
          <AlertIcon aria-hidden="true" /> {verify.error?.message ?? "Este enlace ya no es válido."}
        </p>
        <p className="mt-2 text-center text-xs text-[var(--content-ink-dim)]">
          Los enlaces vencen a las 24 horas y sirven una sola vez. Si ya confirmaste tu correo, entra con tu contraseña.
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <Link to="/ingresar" className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)]">
            Iniciar sesión
          </Link>
          <Link to="/registro" className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white">
            Registrarme de nuevo
          </Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <div className="flex flex-col items-center gap-3 py-4">
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--content-border)] border-t-accent" aria-hidden="true" />
        <p role="status" className="text-sm text-[var(--content-ink)]">
          Preparando tu espacio…
        </p>
      </div>
    </AuthCard>
  );
}
