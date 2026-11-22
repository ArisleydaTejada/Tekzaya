import { updateAccessInput, type AccessSettings, type UpdateAccessInput } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { accessKeys, getAccessSettings, removeLogo, updateAccessSettings, uploadLogo } from "../../api/access";
import { PLAN_PATH, useEntitlements } from "../../auth/plan";
import { LockIcon, SlidersIcon, XIcon } from "../../components/icons";
import { INPUT_CLASS } from "../../components/AuthCard";
import { notify } from "../../lib/notify";

/**
 * Administración → Acceso (plan SaaS §5.2): cómo entra la gente a la empresa y
 * cómo se ve su pantalla de inicio de sesión.
 */
export function AccesoTab() {
  const { data, isLoading } = useQuery({ queryKey: accessKeys.settings, queryFn: getAccessSettings });

  if (isLoading || !data) return <div role="status" aria-label="Cargando acceso" className="h-64 animate-pulse rounded-2xl bg-[var(--content-surface)]" />;

  // Con `key`: al guardar llega la versión del servidor y el borrador se rehace.
  return <AccessForm key={JSON.stringify(data)} saved={data} />;
}

function AccessForm({ saved }: { saved: AccessSettings }) {
  const ent = useEntitlements();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(saved);
  const [domainInput, setDomainInput] = useState("");
  const [error, setError] = useState("");
  const domainsInPlan = ent.features.domainRestriction;
  const brandingInPlan = ent.features.branding;

  const onSaved = (next: AccessSettings) => {
    queryClient.setQueryData(accessKeys.settings, next);
    void queryClient.invalidateQueries({ queryKey: accessKeys.loginConfig });
  };

  const save = useMutation({
    mutationFn: updateAccessSettings,
    onSuccess: (next) => {
      setError("");
      onSaved(next);
      notify("Acceso guardado", SlidersIcon);
    },
    onError: (cause) => setError(cause.message),
  });

  const logo = useMutation({ mutationFn: uploadLogo, onSuccess: onSaved, onError: (cause) => setError(cause.message) });
  const dropLogo = useMutation({ mutationFn: removeLogo, onSuccess: onSaved });

  function submit() {
    // Solo lo que el plan deja cambiar: el resto la API lo rechazaría.
    const input: UpdateAccessInput = { password: draft.password, google: draft.google };

    if (domainsInPlan) {
      input.allowedDomains = draft.allowedDomains;
      input.autoProvision = draft.autoProvision;
      input.passwordPolicy = draft.passwordPolicy;
    }

    if (brandingInPlan) {
      input.branding = { primaryColor: draft.branding.primaryColor, loginMessage: draft.branding.loginMessage };
    }

    const parsed = updateAccessInput.safeParse(input);

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos");

      return;
    }

    save.mutate(parsed.data);
  }

  function addDomain() {
    const value = domainInput.trim().toLowerCase().replace(/^@/, "");

    if (!value || draft.allowedDomains.includes(value)) return;

    setDraft({ ...draft, allowedDomains: [...draft.allowedDomains, value] });
    setDomainInput("");
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Métodos de acceso">
        <Toggle label="Correo y contraseña" checked={draft.password} onChange={(password) => setDraft({ ...draft, password })} />
        <Toggle label="Google" checked={draft.google} onChange={(google) => setDraft({ ...draft, google })} />
        <p className="text-xs text-[var(--content-ink-dim)]">La pantalla de inicio de sesión muestra solo los que estén activos.</p>
        <p className="flex items-center gap-1.5 text-xs text-[var(--content-ink-dim)]">
          <LockIcon className="h-3.5 w-3.5" aria-hidden="true" /> SSO (SAML / OIDC): plan Empresa, próximamente.
        </p>
      </Card>

      <Card title="Dominios permitidos" locked={!domainsInPlan}>
        <fieldset disabled={!domainsInPlan} className="space-y-3 disabled:opacity-60">
          <p className="text-xs text-[var(--content-ink-dim)]">
            Si hay alguno, Google solo deja entrar correos de estos dominios. Sin ninguno, entra cualquier cuenta que hayas invitado.
          </p>
          <ul className="flex flex-wrap gap-2" aria-label="Dominios permitidos">
            {draft.allowedDomains.map((domain) => (
              <li key={domain} className="flex items-center gap-1 rounded-full border border-[var(--content-border)] px-2.5 py-0.5 text-sm text-[var(--content-ink)]">
                @{domain}
                <button
                  type="button"
                  aria-label={`Quitar ${domain}`}
                  onClick={() => setDraft({ ...draft, allowedDomains: draft.allowedDomains.filter((item) => item !== domain) })}
                  className="text-[var(--content-ink-dim)] hover:text-red"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <label htmlFor="domain" className="sr-only">
              Dominio
            </label>
            <input
              id="domain"
              className={INPUT_CLASS}
              placeholder="empresa.com"
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addDomain();
                }
              }}
            />
            <button type="button" onClick={addDomain} className="shrink-0 rounded-lg border border-[var(--content-border)] px-3 text-sm font-medium text-[var(--content-ink)]">
              Añadir
            </button>
          </div>
          <Toggle
            label="Alta automática: quien entra con Google y un dominio permitido se crea como solicitante"
            checked={draft.autoProvision}
            onChange={(autoProvision) => setDraft({ ...draft, autoProvision })}
          />
        </fieldset>
      </Card>

      <Card title="Política de contraseña" locked={!domainsInPlan}>
        <fieldset disabled={!domainsInPlan} className="grid grid-cols-2 gap-3 disabled:opacity-60">
          <label className="text-xs font-medium text-[var(--content-ink-dim)]">
            Largo mínimo
            <input
              type="number"
              min={10}
              max={64}
              className={`${INPUT_CLASS} mt-1.5`}
              value={draft.passwordPolicy.minLength}
              onChange={(e) => setDraft({ ...draft, passwordPolicy: { ...draft.passwordPolicy, minLength: Number(e.target.value) || 10 } })}
            />
          </label>
          <label className="text-xs font-medium text-[var(--content-ink-dim)]">
            Caducidad
            <select
              className={`${INPUT_CLASS} mt-1.5`}
              value={draft.passwordPolicy.maxAgeDays ?? ""}
              onChange={(e) =>
                setDraft({ ...draft, passwordPolicy: { ...draft.passwordPolicy, maxAgeDays: e.target.value ? Number(e.target.value) : null } })
              }
            >
              <option value="">No caduca</option>
              <option value="90">Cada 90 días</option>
              <option value="180">Cada 180 días</option>
              <option value="365">Cada año</option>
            </select>
          </label>
        </fieldset>
      </Card>

      <Card title="Marca del inicio de sesión" locked={!brandingInPlan}>
        <fieldset disabled={!brandingInPlan} className="space-y-3 disabled:opacity-60">
          <div className="flex items-center gap-3">
            {draft.branding.logoUrl ? (
              <img src={draft.branding.logoUrl} alt="Logo actual" className="h-10 w-auto max-w-[160px] rounded border border-[var(--content-border)] bg-white object-contain p-1" />
            ) : (
              <span className="text-xs text-[var(--content-ink-dim)]">Sin logo: se muestra el de Tekzaya.</span>
            )}
            <label className="cursor-pointer rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-xs font-medium text-[var(--content-ink)]">
              {logo.isPending ? "Subiendo…" : "Subir logo"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];

                  if (file) logo.mutate(file);
                }}
              />
            </label>
            {draft.branding.logoUrl && (
              <button type="button" onClick={() => dropLogo.mutate()} className="text-xs font-medium text-red">
                Quitar
              </button>
            )}
          </div>
          <label className="block text-xs font-medium text-[var(--content-ink-dim)]">
            Color principal
            <span className="mt-1.5 flex items-center gap-2">
              <input
                type="color"
                aria-label="Elegir color"
                value={draft.branding.primaryColor ?? "#58479d"}
                onChange={(e) => setDraft({ ...draft, branding: { ...draft.branding, primaryColor: e.target.value } })}
                className="h-9 w-12 rounded border border-[var(--content-border)]"
              />
              <input
                className={`${INPUT_CLASS} font-mono`}
                value={draft.branding.primaryColor ?? ""}
                placeholder="#58479d"
                onChange={(e) => setDraft({ ...draft, branding: { ...draft.branding, primaryColor: e.target.value || null } })}
              />
            </span>
          </label>
          <label className="block text-xs font-medium text-[var(--content-ink-dim)]">
            Mensaje del inicio de sesión
            <input
              className={`${INPUT_CLASS} mt-1.5`}
              maxLength={160}
              placeholder="Usa tu correo @empresa.com"
              value={draft.branding.loginMessage ?? ""}
              onChange={(e) => setDraft({ ...draft, branding: { ...draft.branding, loginMessage: e.target.value || null } })}
            />
          </label>
        </fieldset>
      </Card>

      <div className="flex items-center justify-end gap-3 lg:col-span-2">
        {error && (
          <p role="alert" className="text-xs text-red">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={save.isPending}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dim disabled:opacity-60"
        >
          {save.isPending ? "Guardando…" : "Guardar cambios"}
        </button>
      </div>
    </div>
  );
}

function Card({ title, locked = false, children }: { title: string; locked?: boolean; children: ReactNode }) {
  return (
    <section className="space-y-3 rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4">
      <h3 className="flex items-center gap-1.5 font-display text-sm font-semibold text-[var(--content-ink)]">
        {title}
        {locked && <LockIcon className="h-3.5 w-3.5 text-[var(--content-ink-dim)]" aria-label="No incluido en tu plan" />}
      </h3>
      {children}
      {locked && (
        <p className="text-xs text-[var(--content-ink-dim)]">
          Incluido desde el plan Profesional.{" "}
          <Link to={PLAN_PATH} className="font-medium text-accent-ink underline-offset-2 hover:underline">
            Ver planes
          </Link>
        </p>
      )}
    </section>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-sm text-[var(--content-ink)]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--color-accent)]" />
      <span>{label}</span>
    </label>
  );
}
