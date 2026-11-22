import { workspaceLookupInput } from "@tekzaya/shared";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { lookupWorkspaces } from "../api/access";
import { AuthCard, INPUT_CLASS, LABEL_CLASS } from "../components/AuthCard";
import { MailIcon } from "../components/icons";

/**
 * "Buscar mi espacio" desde `app.` (plan SaaS §5.1). Los enlaces llegan por
 * correo: la pantalla responde lo mismo exista o no la cuenta, para que nadie
 * pueda averiguar qué correos están registrados.
 */
export default function EncontrarPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const lookup = useMutation({ mutationFn: lookupWorkspaces });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = workspaceLookupInput.safeParse({ email: email.trim() });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Escribe un correo válido");

      return;
    }

    setError("");
    lookup.mutate(parsed.data.email);
  }

  if (lookup.isSuccess) {
    return (
      <AuthCard>
        <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-accent/15 text-accent-ink">
          <MailIcon aria-hidden="true" />
        </span>
        <h1 className="text-center font-display text-xl font-semibold text-[var(--content-ink)]">Revisa tu correo</h1>
        <p className="mt-2 text-center text-sm text-[var(--content-ink-dim)]">
          Si {email.trim().toLowerCase()} tiene espacios en Tekzaya, te enviamos los enlaces para entrar.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      <h1 className="font-display text-xl font-semibold text-[var(--content-ink)]">Busca tu espacio</h1>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">Escribe tu correo y te enviamos el enlace de cada empresa donde tienes cuenta.</p>
      <form onSubmit={handleSubmit} noValidate>
        <label htmlFor="email" className={LABEL_CLASS}>
          Correo electrónico
        </label>
        <input id="email" type="email" autoComplete="email" className={INPUT_CLASS} value={email} onChange={(e) => setEmail(e.target.value)} />
        {(error || lookup.isError) && <p className="mt-1.5 text-xs text-red">{error || lookup.error?.message}</p>}
        <button
          type="submit"
          disabled={lookup.isPending}
          className="mt-5 w-full rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:bg-accent-dim disabled:opacity-60"
        >
          {lookup.isPending ? "Enviando…" : "Enviarme los enlaces"}
        </button>
      </form>
      <p className="mt-4 text-center text-xs text-[var(--content-ink-dim)]">
        ¿Tu empresa aún no usa Tekzaya?{" "}
        <Link to="/registro" className="font-medium text-accent-ink underline-offset-2 hover:underline">
          Crea su espacio
        </Link>
      </p>
    </AuthCard>
  );
}
