import { signupInput, slugProblem, suggestSlug, type SignupInput } from "@tekzaya/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { checkSlug, signup } from "../api/access";
import { AuthCard, INPUT_CLASS, LABEL_CLASS, platformHost } from "../components/AuthCard";
import { AlertIcon, CheckIcon, EyeIcon, EyeOffIcon, MailIcon } from "../components/icons";

/**
 * Registro de una empresa (plan SaaS §5.4): nombre, subdominio validado en vivo
 * y la cuenta del administrador. Después llega un correo para confirmarla.
 */
export default function RegistroPage() {
  const [form, setForm] = useState({ companyName: "", slug: "", name: "", email: "", password: "" });
  const [slugEdited, setSlugEdited] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [debouncedSlug, setDebouncedSlug] = useState("");

  const slug = slugEdited ? form.slug : suggestSlug(form.companyName);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSlug(slug), 350);

    return () => window.clearTimeout(timer);
  }, [slug]);

  // Lo que se puede comprobar aquí no viaja al servidor.
  const localProblem = debouncedSlug ? slugProblem(debouncedSlug) : null;

  const availability = useQuery({
    queryKey: ["slug-check", debouncedSlug],
    queryFn: () => checkSlug(debouncedSlug),
    enabled: debouncedSlug.length > 0 && !localProblem,
    staleTime: 10_000,
  });

  const submit = useMutation({ mutationFn: (input: SignupInput) => signup(input) });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = signupInput.safeParse({ ...form, slug });

    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])));

      return;
    }

    setErrors({});
    submit.mutate(parsed.data);
  }

  const set = (field: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [field]: value }));

  if (submit.isSuccess) {
    return (
      <AuthCard>
        <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-accent/15 text-accent-ink">
          <MailIcon aria-hidden="true" />
        </span>
        <h1 className="text-center font-display text-xl font-semibold text-[var(--content-ink)]">Revisa tu correo</h1>
        <p className="mt-2 text-center text-sm text-[var(--content-ink-dim)]">
          Te enviamos un enlace a <strong className="text-[var(--content-ink)]">{form.email.trim().toLowerCase()}</strong> para
          confirmar tu cuenta y abrir el espacio de {form.companyName}. Vence en 24 horas.
        </p>
        {import.meta.env.DEV && (
          <p className="mt-4 rounded-lg bg-[var(--content-bg)] px-3 py-2 text-xs text-[var(--content-ink-dim)]">
            En desarrollo, los correos llegan a Mailpit:{" "}
            <a href="http://localhost:8025" target="_blank" rel="noreferrer" className="font-medium text-accent-ink underline">
              localhost:8025
            </a>
          </p>
        )}
      </AuthCard>
    );
  }

  const slugMessage = !slug
    ? null
    : localProblem ??
      (availability.data && availability.data.slug === slug
        ? availability.data.available
          ? null
          : availability.data.reason
        : null);

  const slugOk = Boolean(slug) && !localProblem && availability.data?.slug === slug && availability.data.available;

  return (
    <AuthCard wide>
      <h1 className="font-display text-xl font-semibold text-[var(--content-ink)]">Crea el espacio de tu empresa</h1>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">
        14 días gratis del plan Profesional, sin tarjeta. Tickets y Mantenimiento incluidos.
      </p>

      <form onSubmit={handleSubmit} noValidate>
        <label htmlFor="companyName" className={LABEL_CLASS}>
          Nombre de la empresa
        </label>
        <input id="companyName" className={INPUT_CLASS} value={form.companyName} onChange={(e) => set("companyName")(e.target.value)} autoComplete="organization" />
        {errors["companyName"] && <p className="mt-1.5 text-xs text-red">{errors["companyName"]}</p>}

        <label htmlFor="slug" className={LABEL_CLASS}>
          Dirección de tu espacio
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="slug"
            className={`${INPUT_CLASS} font-mono`}
            value={slug}
            onChange={(e) => {
              setSlugEdited(true);
              set("slug")(e.target.value.toLowerCase());
            }}
            aria-describedby="slug-help"
            spellCheck={false}
          />
          <span className="shrink-0 text-sm text-[var(--content-ink-dim)]">.{platformHost()}</span>
        </div>
        <p id="slug-help" role="status" className="mt-1.5 flex items-center gap-1 text-xs">
          {slugMessage ? (
            <span className="flex items-center gap-1 text-red">
              <AlertIcon className="h-3.5 w-3.5" aria-hidden="true" /> {slugMessage}
            </span>
          ) : slugOk ? (
            <span className="flex items-center gap-1 text-green">
              <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" /> Disponible
            </span>
          ) : (
            <span className="text-[var(--content-ink-dim)]">Minúsculas, números y guiones.</span>
          )}
        </p>

        <label htmlFor="name" className={LABEL_CLASS}>
          Tu nombre
        </label>
        <input id="name" className={INPUT_CLASS} value={form.name} onChange={(e) => set("name")(e.target.value)} autoComplete="name" />
        {errors["name"] && <p className="mt-1.5 text-xs text-red">{errors["name"]}</p>}

        <label htmlFor="email" className={LABEL_CLASS}>
          Tu correo de trabajo
        </label>
        <input id="email" type="email" className={INPUT_CLASS} value={form.email} onChange={(e) => set("email")(e.target.value)} autoComplete="email" />
        {errors["email"] && <p className="mt-1.5 text-xs text-red">{errors["email"]}</p>}

        <label htmlFor="password" className={LABEL_CLASS}>
          Contraseña
        </label>
        <div className="relative">
          <input
            id="password"
            type={revealed ? "text" : "password"}
            className={`${INPUT_CLASS} pr-10`}
            value={form.password}
            onChange={(e) => set("password")(e.target.value)}
            autoComplete="new-password"
          />
          <button
            type="button"
            onClick={() => setRevealed((value) => !value)}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[var(--content-ink-dim)] transition-colors hover:text-[var(--content-ink)]"
            aria-label={revealed ? "Ocultar contraseña" : "Mostrar contraseña"}
            aria-pressed={revealed}
          >
            {revealed ? <EyeOffIcon /> : <EyeIcon />}
          </button>
        </div>
        <p className={`mt-1.5 text-xs ${errors["password"] ? "text-red" : "text-[var(--content-ink-dim)]"}`}>
          {errors["password"] ?? "Al menos 10 caracteres, combinando letras y números."}
        </p>

        {submit.isError && (
          <p role="alert" className="mt-4 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-xs font-medium text-red">
            {submit.error.message}
          </p>
        )}

        <button
          type="submit"
          disabled={submit.isPending}
          className="mt-5 w-full rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:bg-accent-dim disabled:opacity-60"
        >
          {submit.isPending ? "Creando…" : "Crear mi espacio"}
        </button>
      </form>

      <p className="mt-4 text-center text-xs text-[var(--content-ink-dim)]">
        ¿Tu empresa ya usa Tekzaya?{" "}
        <Link to="/encontrar" className="font-medium text-accent-ink underline-offset-2 hover:underline">
          Busca tu espacio
        </Link>
      </p>
    </AuthCard>
  );
}
