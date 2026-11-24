import { loginInput } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { accessKeys, forgotPassword, getLoginConfig } from "../api/access";
import { getGoogleClientId, login, loginWithGoogle } from "../api/auth";
import ticketsShot from "../assets/login/tickets.png";
import { loadGoogleIdentity } from "../lib/googleIdentity";
import { ApiRequestError } from "../api/client";
import { ME_QUERY_KEY } from "../auth/AuthContext";
import { Field } from "../components/Field";
import { GoogleMark } from "../components/GoogleMark";
import { LeverButton } from "../components/LeverButton";
import { LogoLockup } from "../components/Logo";
import { AlertIcon, CheckIcon, LockIcon, MailIcon } from "../components/icons";

type FormStatus = "idle" | "loading" | "error" | "locked" | "success";

/*
 * La plancha izquierda es oscura en los dos temas, así que su logotipo va siempre en blanco;
 * el del formulario se posa en la placa clara y va en negro.
 */
function Wordmark({ size = "md", on, className = "" }: {
  size?: "sm" | "md";
  on: "dark" | "light";
  className?: string;
}) {
  return (
    <LogoLockup
      on={on}
      className={`w-auto object-contain object-left ${size === "md" ? "h-20" : "h-9"} ${className}`}
    />
  );
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<FormStatus>("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [googleMessage, setGoogleMessage] = useState("");
  const [resetNote, setResetNote] = useState("");

  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Plan SaaS F3 §5.1: el nombre, la marca y los métodos de la empresa del subdominio.
  const config = useQuery({ queryKey: accessKeys.loginConfig, queryFn: getLoginConfig, retry: false, staleTime: 60_000 });
  const tenant = config.data;
  const passwordEnabled = tenant?.methods.password ?? true;
  const googleEnabled = tenant?.methods.google ?? true;
  const brandColor = tenant?.branding?.primaryColor ?? undefined;

  const forgot = useMutation({
    mutationFn: forgotPassword,
    onSuccess: (_data, sent) =>
      setResetNote(`Si ${sent} tiene cuenta aquí, te enviamos un enlace para elegir una contraseña nueva.`),
    onError: (error) => setResetNote(error.message),
  });

  function handleForgot() {
    const parsed = loginInput.shape.email.safeParse(email.trim());

    if (!parsed.success) {
      setResetNote("Escribe tu correo arriba y vuelve a pulsar «¿Olvidaste tu contraseña?».");

      return;
    }

    forgot.mutate(parsed.data);
  }

  function handleAuthError(error: Error): void {
    const isApiError = error instanceof ApiRequestError;

    // La cuenta es de otra empresa: el servidor ya comprobó la contraseña y manda
    // un pase de un solo uso para entrar en su subdominio.
    if (isApiError && error.code === "other_workspace" && typeof error.details.url === "string") {
      setStatus("success");
      window.location.assign(error.details.url);

      return;
    }
    // El servidor distingue bloqueo de credenciales incorrectas; la interfaz
    // refleja esa diferencia en vez de inventar su propio contador.
    setStatus(isApiError && error.code === "account_locked" ? "locked" : "error");
    setErrorMessage(
      isApiError ? error.message : "No se pudo contactar con el servidor. Inténtalo de nuevo.",
    );
  }

  const loginMutation = useMutation({
    mutationFn: login,
    onSuccess: (me) => {
      setStatus("success");
      queryClient.setQueryData(ME_QUERY_KEY, me);
      navigate("/tablero", { replace: true });
    },
    onError: handleAuthError,
  });

  const googleMutation = useMutation({
    mutationFn: loginWithGoogle,
    onSuccess: (me) => {
      queryClient.setQueryData(ME_QUERY_KEY, me);
      navigate("/tablero", { replace: true });
    },
    onError: (error) => {
      setGoogleMessage(
        error instanceof ApiRequestError
          ? error.message
          : "No se pudo contactar con el servidor.",
      );
    },
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();

    if (status === "loading") return;

    // El mismo esquema que valida el backend valida aquí (spec §10.1).
    const parsed = loginInput.safeParse({ email: email.trim(), password });

    if (!parsed.success) {
      setStatus("error");
      setErrorMessage(parsed.error.issues[0]?.message ?? "Revisa los datos");

      return;
    }

    setStatus("loading");
    setErrorMessage("");
    loginMutation.mutate(parsed.data);
  }

  const googleHost = useRef<HTMLDivElement>(null);

  const { data: googleClientId } = useQuery({
    queryKey: ["auth", "google-config"],
    queryFn: getGoogleClientId,
    staleTime: Infinity,
  });

  const { mutate: sendGoogleCredential } = googleMutation;

  // El botón oficial de Google se monta oculto y el nuestro lo acciona: así se
  // conserva el diseño de la pantalla sin perder el flujo que Google verifica.
  useEffect(() => {
    if (!googleClientId || !googleHost.current) return;
    const host = googleHost.current;
    let cancelled = false;

    loadGoogleIdentity()
      .then((google) => {
        if (cancelled) return;
        google.initialize({
          client_id: googleClientId,
          callback: ({ credential }) => sendGoogleCredential(credential),
        });
        google.renderButton(host, { type: "standard", size: "large", width: 300 });
      })
      .catch(() => setGoogleMessage("No se pudo cargar Google. Revisa tu conexión."));

    return () => {
      cancelled = true;
    };
  }, [googleClientId, sendGoogleCredential]);

  function handleGoogle() {
    setGoogleMessage("");

    if (googleClientId === null) {
      setGoogleMessage("El acceso con Google no está configurado en este servidor");

      return;
    }

    const target = googleHost.current?.querySelector<HTMLElement>("div[role=button]");

    if (target) target.click();
    else setGoogleMessage("Google todavía está cargando. Inténtalo de nuevo.");
  }

  if (config.isError && config.error instanceof ApiRequestError && config.error.code === "tenant_not_found") {
    return <WorkspaceNotFound />;
  }

  return (
    <div className="min-h-dvh w-full bg-panel lg:flex">
      {/* Panel de marca: logo y lema arriba; una tablet inclinada con el sistema se sale por la esquina. */}
      <section className="relative hidden overflow-hidden bg-panel px-10 py-12 lg:block lg:w-1/2 xl:px-16">
        <div className="relative z-10 max-w-md">
          <Wordmark size="sm" on="dark" />

          <h2 className="font-display mt-10 text-3xl font-semibold leading-tight text-white xl:text-[2rem]">
            Soporte y mantenimiento, en un solo lugar.
          </h2>
          <p className="mt-3 text-sm text-panel-ink-dim">
            Tickets, equipos y reportes de tu organización, a un inicio de sesión.
          </p>
        </div>

        <div
          aria-hidden="true"
          className="absolute left-[26%] top-[40%] w-[88%] origin-top-left rotate-[16deg] rounded-[2rem] bg-black p-3 shadow-2xl shadow-black/70 ring-1 ring-white/15"
        >
          <img
            src={ticketsShot}
            alt=""
            className="block w-full rounded-[1.4rem]"
          />
        </div>
      </section>

      {/* Mounting seam — the panel and the placard read as two physically joined plates */}
      <div
        className="relative hidden w-2 shrink-0 lg:block"
        style={{
          background: "linear-gradient(180deg, #08070b 0%, #3a3444 12%, #58506a 50%, #3a3444 88%, #08070b 100%)",
          boxShadow: "inset 1px 0 1px rgba(255,255,255,0.06), inset -1px 0 1px rgba(0,0,0,0.7)",
        }}
        aria-hidden="true"
      />

      {/* Placard — the form, always visible */}
      {/* La plancha es clara en los dos temas: sus avisos usan los tonos de superficie clara. */}
      <section
        data-surface="light"
        className="flex min-h-dvh w-full items-center justify-center bg-placard px-6 py-12 lg:min-h-0 lg:w-1/2"
      >
        <div className="w-full max-w-sm">
          {tenant?.branding?.logoUrl ? (
            <img src={tenant.branding.logoUrl} alt={tenant.name} className="mb-8 h-12 w-auto max-w-[220px] object-contain object-left" />
          ) : (
            <Wordmark size="sm" on="light" className="mb-8 lg:hidden" />
          )}

          <h1 className="font-display text-3xl font-semibold tracking-tight text-placard-ink">Bienvenido de nuevo</h1>
          <p className="mt-1.5 text-sm text-placard-ink-dim">
            {tenant ? `Inicia sesión en ${tenant.name}.` : "Inicia sesión para continuar."}
          </p>
          {tenant?.branding?.loginMessage && (
            <p className="mt-3 rounded-lg border border-placard-border px-3 py-2 text-sm text-placard-ink">{tenant.branding.loginMessage}</p>
          )}

          {passwordEnabled && (
          <form onSubmit={handleSubmit} noValidate className="mt-7">
            <div className="flex flex-col gap-4">
              <Field
                label="Correo electrónico"
                icon={<MailIcon />}
                type="email"
                autoComplete="username"
                placeholder="tu.nombre@empresa.com"
                value={email}
                disabled={status === "locked"}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <Field
                label="Contraseña"
                icon={<LockIcon />}
                revealable
                autoComplete="current-password"
                placeholder="Tu contraseña"
                value={password}
                disabled={status === "locked"}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            <div className="mt-2.5 text-right">
              <button
                type="button"
                onClick={handleForgot}
                disabled={forgot.isPending}
                className="text-xs font-medium text-accent-ink underline-offset-2 hover:underline"
              >
                ¿Olvidaste tu contraseña?
              </button>
              {resetNote && (
                <motion.p role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-1.5 text-left text-xs text-placard-ink-dim">
                  {resetNote}
                </motion.p>
              )}
            </div>

            <AnimatePresence mode="wait">
              {status === "error" && (
                <motion.p
                  key="error"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mt-4 flex items-start gap-1.5 overflow-hidden rounded-lg border-2 border-red bg-red/10 px-3 py-2 text-xs font-medium text-red"
                >
                  <AlertIcon className="mt-0.5 shrink-0" />
                  <span>{errorMessage}</span>
                </motion.p>
              )}
              {status === "locked" && (
                <motion.p
                  key="locked"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mt-4 flex items-start gap-1.5 overflow-hidden rounded-lg border-2 border-amber bg-amber/10 px-3 py-2 text-xs font-medium text-amber"
                >
                  <AlertIcon className="mt-0.5 shrink-0" />
                  <span>{errorMessage}</span>
                </motion.p>
              )}
            </AnimatePresence>

            <motion.button
              type="submit"
              disabled={status === "locked" || status === "loading" || status === "success"}
              whileTap={status === "idle" || status === "error" ? { y: 1 } : undefined}
              style={brandColor ? { backgroundColor: brandColor } : undefined}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white shadow-[0_10px_20px_-10px_rgba(88,71,157,0.65)] transition-colors hover:bg-accent-dim disabled:cursor-not-allowed disabled:opacity-70"
            >
              {status === "loading" && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
              )}
              {status === "success" && <CheckIcon />}
              {status === "success"
                ? "Sesión iniciada"
                : status === "loading"
                  ? "Verificando…"
                  : status === "locked"
                    ? "Cuenta bloqueada"
                    : "Iniciar sesión"}
            </motion.button>
          </form>
          )}

          {passwordEnabled && googleEnabled && (
            <div className="my-6 flex items-center gap-3">
              <span className="h-px flex-1 bg-placard-border" />
              <span className="text-xs uppercase tracking-[0.14em] text-placard-ink-dim">o</span>
              <span className="h-px flex-1 bg-placard-border" />
            </div>
          )}

          {googleEnabled && (
            <div className={passwordEnabled ? "" : "mt-7"}>
              <LeverButton icon={<GoogleMark />} busy={googleMutation.isPending} onClick={handleGoogle}>
                Continuar con Google
              </LeverButton>
            </div>
          )}
          <div ref={googleHost} aria-hidden="true" className="pointer-events-none absolute h-0 w-0 overflow-hidden opacity-0" />
          <AnimatePresence>
            {googleMessage && (
              <motion.p
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="mt-2.5 flex items-start gap-1.5 overflow-hidden rounded-lg border-2 border-red bg-red/10 px-3 py-2 text-xs font-medium text-red"
              >
                <AlertIcon className="mt-0.5 shrink-0" />
                <span>{googleMessage}</span>
              </motion.p>
            )}
          </AnimatePresence>

          <p className="mt-8 text-center text-xs text-placard-ink-dim">¿No tienes cuenta? El administrador te invita.</p>
          <p className="mt-2 text-center text-xs text-placard-ink-dim">
            ¿Es otra empresa?{" "}
            <Link to="/encontrar" className="font-medium text-accent-ink underline-offset-2 hover:underline">
              Busca tu espacio
            </Link>{" "}
            ·{" "}
            <Link to="/registro" className="font-medium text-accent-ink underline-offset-2 hover:underline">
              Crea el de tu empresa
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}

/** El subdominio no corresponde a ninguna empresa: se ofrece buscar la propia o crear una. */
function WorkspaceNotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--content-bg)] px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-6 text-center">
        <LogoLockup className="mx-auto mb-6 h-9 w-auto object-contain" />
        <h1 className="font-display text-xl font-semibold text-[var(--content-ink)]">Esta empresa no existe en Tekzaya</h1>
        <p className="mt-2 text-sm text-[var(--content-ink-dim)]">Revisa la dirección o busca tu espacio con tu correo.</p>
        <div className="mt-5 flex flex-col gap-2">
          <Link to="/encontrar" className="rounded-lg bg-accent py-2 text-sm font-semibold text-white hover:bg-accent-dim">
            Buscar mi espacio
          </Link>
          <Link to="/registro" className="rounded-lg border border-[var(--content-border)] py-2 text-sm font-medium text-[var(--content-ink)]">
            Crear el espacio de mi empresa
          </Link>
        </div>
      </div>
    </main>
  );
}
