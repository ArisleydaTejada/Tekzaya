import type { PlatformLoginChallenge } from "@tekzaya/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { login, messageOf, operatorKey, verifyCode } from "../api";
import { INPUT, LABEL, PRIMARY } from "../components/ui";

/**
 * Inicio de sesión de la consola (plan SaaS §8.1): contraseña y, siempre, el
 * código de la aplicación. La primera vez se configura la aplicación aquí mismo.
 */
export default function LoginPage() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<PlatformLoginChallenge | null>(null);

  const first = useMutation({ mutationFn: () => login(email, password), onSuccess: setChallenge });

  const second = useMutation({
    mutationFn: () => verifyCode(challenge!.challenge, code.trim()),
    onSuccess: (operator) => queryClient.setQueryData(operatorKey, operator),
  });

  const onPassword = (event: FormEvent) => {
    event.preventDefault();
    first.mutate();
  };

  const onCode = (event: FormEvent) => {
    event.preventDefault();
    second.mutate();
  };

  const error = first.error ?? second.error;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-panel px-4 py-10 font-body">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-6 shadow-placard">
        <div className="mb-5 flex items-center gap-2.5">
          <img src="/logo-icon.png" alt="" className="h-8 w-8" />
          <div>
            <h1 className="font-display text-lg font-semibold text-[var(--content-ink)]">Consola de Tekzaya</h1>
            <p className="text-xs text-[var(--content-ink-dim)]">Solo para el equipo de la plataforma</p>
          </div>
        </div>

        {!challenge ? (
          <form onSubmit={onPassword} className="flex flex-col gap-3">
            <div>
              <label htmlFor="email" className={LABEL}>
                Correo
              </label>
              <input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
            </div>
            <div>
              <label htmlFor="password" className={LABEL}>
                Contraseña
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={INPUT}
              />
            </div>
            <button type="submit" disabled={first.isPending} className={`${PRIMARY} mt-1 w-full py-2`}>
              {first.isPending ? "Comprobando…" : "Continuar"}
            </button>
          </form>
        ) : (
          <form onSubmit={onCode} className="flex flex-col gap-3">
            {challenge.enroll ? (
              <div className="rounded-lg bg-[var(--content-bg)] p-3 text-sm text-[var(--content-ink)]">
                <p className="font-semibold">Configura la verificación en dos pasos</p>
                <p className="mt-1 text-xs text-[var(--content-ink-dim)]">
                  Es obligatoria en la consola. En tu aplicación de códigos (Google Authenticator, Microsoft Authenticator, 1Password…)
                  agrega una cuenta con esta clave:
                </p>
                <p className="mt-2 break-all font-mono text-sm tracking-wider" aria-label="Clave para la aplicación de códigos">
                  {challenge.enroll.secret.replace(/(.{4})/g, "$1 ").trim()}
                </p>
                <a href={challenge.enroll.uri} className="mt-1 inline-block text-xs font-medium text-accent-ink hover:underline">
                  Abrir en la aplicación de este dispositivo
                </a>
              </div>
            ) : (
              <p className="text-sm text-[var(--content-ink)]">Escribe el código de 6 dígitos de tu aplicación.</p>
            )}
            <div>
              <label htmlFor="code" className={LABEL}>
                Código de verificación
              </label>
              <input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                className={`${INPUT} font-mono text-lg tracking-[0.4em]`}
              />
            </div>
            <button type="submit" disabled={second.isPending || code.length !== 6} className={`${PRIMARY} w-full py-2`}>
              {second.isPending ? "Verificando…" : "Entrar"}
            </button>
            <button
              type="button"
              onClick={() => {
                setChallenge(null);
                setCode("");
                second.reset();
              }}
              className="text-xs text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
            >
              Volver
            </button>
          </form>
        )}

        {error && (
          <p role="alert" className="mt-3 text-sm text-red">
            {messageOf(error)}
          </p>
        )}
      </div>
    </main>
  );
}
