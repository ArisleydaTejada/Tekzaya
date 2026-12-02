import { inviteUserInput, SUGGESTED_AREAS } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { accessKeys, clearSampleData, completeOnboarding, getOnboarding, loadSampleData } from "../api/access";
import { adminKeys, createArea, deleteArea, inviteUser, listAdminAreas } from "../api/admin";
import { ME_QUERY_KEY, useAuth } from "../auth/AuthContext";
import { INPUT_CLASS, LABEL_CLASS } from "../components/AuthCard";
import { CheckIcon, PlusIcon, XIcon } from "../components/icons";
import { RolePicker, roleForArea, type RoleChoice } from "../components/RolePicker";
import { PageHeader } from "../components/PageHeader";

/**
 * Asistente de bienvenida (plan SaaS §5.4): áreas, técnicos y datos de ejemplo.
 * Cada paso se puede saltar; el último deja la empresa lista para el primer ticket.
 */

const STEPS = ["Áreas", "Técnicos", "Datos de ejemplo"] as const;

export default function BienvenidaPage() {
  const { me } = useAuth();
  const [step, setStep] = useState(0);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const finish = useMutation({
    mutationFn: completeOnboarding,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
      navigate("/tickets/nuevo", { replace: true });
    },
  });

  if (me?.role !== "admin") return <Navigate to="/tablero" replace />;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title={`Bienvenido a Tekzaya, ${me.name.split(" ")[0]}`} subtitle={`Prepara el espacio de ${me.tenant?.name ?? "tu empresa"} en tres pasos.`} />

      <ol className="mb-6 flex gap-2" aria-label="Pasos">
        {STEPS.map((label, index) => (
          <li
            key={label}
            aria-current={index === step ? "step" : undefined}
            className={`flex flex-1 items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
              index === step
                ? "border-accent bg-accent/10 font-semibold text-[var(--content-ink)]"
                : "border-[var(--content-border)] text-[var(--content-ink-dim)]"
            }`}
          >
            <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${index < step ? "bg-accent text-white" : "bg-[var(--content-bg)]"}`}>
              {index < step ? <CheckIcon className="h-3 w-3" aria-hidden="true" /> : index + 1}
            </span>
            {label}
          </li>
        ))}
      </ol>

      <section className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5">
        {step === 0 && <AreasStep />}
        {step === 1 && <InviteStep />}
        {step === 2 && <SampleStep />}
      </section>

      <div className="mt-4 flex items-center justify-between">
        <button
          type="button"
          onClick={() => setStep((value) => value - 1)}
          disabled={step === 0}
          className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-sm font-medium text-[var(--content-ink)] disabled:invisible"
        >
          Atrás
        </button>
        {step < STEPS.length - 1 ? (
          <button type="button" onClick={() => setStep((value) => value + 1)} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dim">
            Siguiente
          </button>
        ) : (
          <button
            type="button"
            onClick={() => finish.mutate()}
            disabled={finish.isPending}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dim disabled:opacity-60"
          >
            Terminar y crear el primer ticket
          </button>
        )}
      </div>
    </div>
  );
}

function AreasStep() {
  const queryClient = useQueryClient();
  const { data: areas = [] } = useQuery({ queryKey: adminKeys.areas, queryFn: listAdminAreas });
  const [name, setName] = useState("");

  const add = useMutation({
    mutationFn: (input: { name: string; color: string }) => createArea({ ...input, receivesTickets: true, categories: [] }),
    onSuccess: (items) => {
      queryClient.setQueryData(adminKeys.areas, items);
      setName("");
    },
  });

  const remove = useMutation({
    mutationFn: deleteArea,
    onSuccess: (items) => queryClient.setQueryData(adminKeys.areas, items),
  });

  const existing = new Set(areas.map((area) => area.name.toLowerCase()));
  const failure = add.error ?? remove.error;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();

    if (name.trim().length >= 2) add.mutate({ name: name.trim(), color: "#7c8cae" });
  }

  return (
    <div>
      <h2 className="font-display text-lg font-semibold text-[var(--content-ink)]">¿Qué áreas atienden solicitudes?</h2>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">Cada ticket va a un área. Empieza con las que tengas; después puedes añadir más.</p>

      <ul className="mt-4 flex flex-wrap gap-2" aria-label="Áreas creadas">
        {areas.map((area) => (
          <li key={area.id} className="flex items-center gap-1.5 rounded-full border border-[var(--content-border)] py-1 pl-3 pr-1.5 text-sm text-[var(--content-ink)]">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: area.color }} aria-hidden="true" />
            {area.name}
            <button
              type="button"
              onClick={() => remove.mutate(area.id)}
              disabled={remove.isPending}
              aria-label={`Quitar ${area.name}`}
              title="Quitar"
              className="flex h-5 w-5 items-center justify-center rounded-full text-[var(--content-ink-dim)] hover:bg-red/15 hover:text-red"
            >
              <XIcon className="h-3 w-3" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>

      <p className="mt-4 text-xs font-medium text-[var(--content-ink-dim)]">Sugerencias</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {SUGGESTED_AREAS.filter((area) => !existing.has(area.name.toLowerCase())).map((area) => (
          <button
            key={area.name}
            type="button"
            onClick={() => add.mutate(area)}
            disabled={add.isPending}
            className="flex items-center gap-1 rounded-full border border-dashed border-accent/60 px-3 py-1 text-sm text-accent-ink hover:bg-accent/10"
          >
            <PlusIcon className="h-3.5 w-3.5" aria-hidden="true" /> {area.name}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
        <label htmlFor="new-area" className="sr-only">
          Otra área
        </label>
        <input id="new-area" className={INPUT_CLASS} placeholder="Otra área, por ejemplo Compras" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="shrink-0 rounded-lg border border-[var(--content-border)] px-3 text-sm font-medium text-[var(--content-ink)]">
          Añadir
        </button>
      </form>
      {failure && <p className="mt-2 text-xs text-red">{failure.message}</p>}
    </div>
  );
}

function InviteStep() {
  const { data: areas = [] } = useQuery({ queryKey: adminKeys.areas, queryFn: listAdminAreas });
  const serving = areas.filter((area) => area.isActive !== false);
  const [form, setForm] = useState({ name: "", email: "", areaId: "" });
  const [roleChoice, setRoleChoice] = useState<RoleChoice>({ role: "employee", isAreaSupervisor: false, hasGlobalReadAccess: false });
  const [invited, setInvited] = useState<string[]>([]);
  const [error, setError] = useState("");
  const areaId = form.areaId || serving[0]?.id || "";
  const area = areas.find((item) => item.id === areaId);

  const invite = useMutation({
    mutationFn: inviteUser,
    onSuccess: (_result, input) => {
      setInvited((list) => [...list, input.email]);
      setForm({ name: "", email: "", areaId });
    },
    onError: (cause) => setError(cause.message),
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const parsed = inviteUserInput.safeParse({ ...form, areaId, ...roleChoice });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos");

      return;
    }

    setError("");
    invite.mutate(parsed.data);
  }

  return (
    <div>
      <h2 className="font-display text-lg font-semibold text-[var(--content-ink)]">Invita a tu equipo</h2>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">
        Les llega un correo para elegir su contraseña. Los técnicos y supervisores cuentan para el plan; los solicitantes solo piden ayuda y no tienen costo.
      </p>
      <form onSubmit={handleSubmit} noValidate className="grid gap-x-3 sm:grid-cols-2">
        <div>
          <label htmlFor="invite-name" className={LABEL_CLASS}>
            Nombre
          </label>
          <input id="invite-name" className={INPUT_CLASS} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div>
          <label htmlFor="invite-email" className={LABEL_CLASS}>
            Correo
          </label>
          <input id="invite-email" type="email" className={INPUT_CLASS} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </div>
        <div>
          <label htmlFor="invite-area" className={LABEL_CLASS}>
            Área
          </label>
          <select
            id="invite-area"
            className={INPUT_CLASS}
            value={areaId}
            onChange={(e) => {
              setForm({ ...form, areaId: e.target.value });
              setRoleChoice((current) => roleForArea(current, areas.find((item) => item.id === e.target.value)));
            }}
          >
            {serving.map((area) => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
          </select>
        </div>
        <div className="mt-4">
          <RolePicker {...roleChoice} areaReceivesTickets={area?.receivesTickets ?? true} onChange={setRoleChoice} />
        </div>
        <div className="flex items-end sm:col-span-2">
          <button
            type="submit"
            disabled={invite.isPending}
            className="mt-4 w-full rounded-lg border border-[var(--content-border)] py-2 text-sm font-medium text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
          >
            Invitar
          </button>
        </div>
      </form>
      {error && <p className="mt-2 text-xs text-red">{error}</p>}
      {invited.length > 0 && (
        <ul className="mt-4 flex flex-col gap-1 text-sm text-[var(--content-ink)]" aria-label="Invitaciones enviadas">
          {invited.map((email) => (
            <li key={email} className="flex items-center gap-1.5">
              <CheckIcon className="h-3.5 w-3.5 text-accent-ink" aria-hidden="true" /> Invitación enviada a {email}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SampleStep() {
  const queryClient = useQueryClient();
  const { data: state } = useQuery({ queryKey: accessKeys.onboarding, queryFn: getOnboarding });
  const { data: areas = [] } = useQuery({ queryKey: adminKeys.areas, queryFn: listAdminAreas });
  const serving = areas.filter((area) => area.receivesTickets !== false && area.isActive !== false);
  const [chosen, setChosen] = useState("");
  const sampleAreaId = chosen || serving[0]?.id || "";

  const onDone = (next: Awaited<ReturnType<typeof getOnboarding>>) => {
    queryClient.setQueryData(accessKeys.onboarding, next);
    void queryClient.invalidateQueries({ queryKey: ["tickets"] });
  };

  const load = useMutation({ mutationFn: () => loadSampleData(sampleAreaId), onSuccess: onDone });
  const clear = useMutation({ mutationFn: clearSampleData, onSuccess: onDone });
  const failure = load.error ?? clear.error;

  return (
    <div>
      <h2 className="font-display text-lg font-semibold text-[var(--content-ink)]">¿Quieres explorar con datos de ejemplo?</h2>
      <p className="mt-1 text-sm text-[var(--content-ink-dim)]">
        Cargamos 4 tickets, 3 equipos y un preventivo para que veas cómo se conecta todo. Los borras con un botón cuando quieras.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {state?.hasSampleData ? (
          <>
            <p role="status" className="flex items-center gap-1.5 text-sm text-[var(--content-ink)]">
              <CheckIcon className="h-4 w-4 text-accent-ink" aria-hidden="true" /> Datos de ejemplo cargados
            </p>
            <button
              type="button"
              onClick={() => clear.mutate()}
              disabled={clear.isPending}
              className="rounded-lg border border-[var(--content-border)] px-3 py-1.5 text-sm font-medium text-red"
            >
              Borrar los datos de ejemplo
            </button>
          </>
        ) : serving.length === 0 ? (
          <p className="text-sm text-[var(--content-ink-dim)]">Crea primero un área que atienda tickets en el paso 1.</p>
        ) : (
          <>
          <label htmlFor="sample-area" className="text-sm text-[var(--content-ink)]">
            En el área
          </label>
          <select
            id="sample-area"
            value={sampleAreaId}
            onChange={(event) => setChosen(event.target.value)}
            className={INPUT_CLASS.replace("w-full", "w-auto min-w-40")}
          >
            {serving.map((area) => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => load.mutate()}
            disabled={load.isPending}
            className="rounded-lg border border-accent/60 px-3 py-1.5 text-sm font-medium text-accent-ink hover:bg-accent/10"
          >
            {load.isPending ? "Cargando…" : "Cargar datos de ejemplo"}
          </button>
          </>
        )}
      </div>
      {failure && <p className="mt-2 text-xs text-red">{failure.message}</p>}
    </div>
  );
}
