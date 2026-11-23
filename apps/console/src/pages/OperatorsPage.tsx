import { PLATFORM_ROLE_LABELS, PLATFORM_ROLES, type PlatformRole } from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { createOperator, getOperators, messageOf, resetOperatorTotp, updateOperator } from "../api";
import { useOperator } from "../App";
import { Card, ErrorBox, formatDate, INPUT, LABEL, Loading, optionOf, PageTitle, PRIMARY, SECONDARY, Table, Td } from "../components/ui";

/** Consola → Operadores (solo el dueño, §8.1). */
export default function OperatorsPage() {
  const me = useOperator();
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["operators"], queryFn: getOperators });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["operators"] });

  const update = useMutation({
    mutationFn: ({ id, change }: { id: string; change: Parameters<typeof updateOperator>[1] }) => updateOperator(id, change),
    onSuccess: refresh,
  });

  const reset = useMutation({ mutationFn: resetOperatorTotp, onSuccess: refresh });
  const actionError = update.error ?? reset.error;

  return (
    <>
      <PageTitle title="Operadores" subtitle="Quién entra a la consola. Todos con verificación en dos pasos." />
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2">
          {isLoading ? (
            <Loading label="Cargando operadores" />
          ) : !data ? (
            <ErrorBox error={error} />
          ) : (
            <Table label="Operadores" head={["Nombre", "Rol", "Dos pasos", "Último acceso", ""]}>
              {data.map((operator) => (
                <tr key={operator.id}>
                  <Td>
                    {operator.name}
                    <span className="block text-xs text-[var(--content-ink-dim)]">{operator.email}</span>
                  </Td>
                  <Td>
                    {operator.id === me.id ? (
                      PLATFORM_ROLE_LABELS[operator.role]
                    ) : (
                      <select
                        aria-label={`Rol de ${operator.name}`}
                        className={INPUT}
                        value={operator.role}
                        onChange={(e) => update.mutate({ id: operator.id, change: { role: optionOf(PLATFORM_ROLES, e.target.value, operator.role) } })}
                      >
                        {PLATFORM_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {PLATFORM_ROLE_LABELS[role]}
                          </option>
                        ))}
                      </select>
                    )}
                  </Td>
                  <Td>{operator.totpEnabled ? "Configurados" : "Pendientes"}</Td>
                  <Td className="whitespace-nowrap">{formatDate(operator.lastLoginAt)}</Td>
                  <Td className="text-right">
                    {operator.id !== me.id && (
                      <div className="flex justify-end gap-2">
                        <button type="button" className={SECONDARY} onClick={() => reset.mutate(operator.id)}>
                          Reiniciar dos pasos
                        </button>
                        <button
                          type="button"
                          className={SECONDARY}
                          onClick={() => update.mutate({ id: operator.id, change: { status: operator.status === "active" ? "disabled" : "active" } })}
                        >
                          {operator.status === "active" ? "Desactivar" : "Activar"}
                        </button>
                      </div>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          {actionError && <p role="alert" className="mt-2 text-sm text-red">{messageOf(actionError)}</p>}
        </div>
        <NewOperator onCreated={refresh} />
      </div>
    </>
  );
}

function NewOperator({ onCreated }: { onCreated: () => void }) {
  const [form, setForm] = useState<{ name: string; email: string; role: PlatformRole; password: string }>({ name: "", email: "", role: "support", password: "" });

  const create = useMutation({
    mutationFn: () => createOperator(form),
    onSuccess: () => {
      setForm({ name: "", email: "", role: "support", password: "" });
      onCreated();
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <Card title="Nuevo operador">
      <form onSubmit={onSubmit} className="flex flex-col gap-2">
        <label className={LABEL}>
          Nombre
          <input className={`${INPUT} mt-0.5`} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className={LABEL}>
          Correo
          <input type="email" className={`${INPUT} mt-0.5`} required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </label>
        <label className={LABEL}>
          Rol
          <select className={`${INPUT} mt-0.5`} value={form.role} onChange={(e) => setForm({ ...form, role: optionOf(PLATFORM_ROLES, e.target.value, form.role) })}>
            {PLATFORM_ROLES.map((role) => (
              <option key={role} value={role}>
                {PLATFORM_ROLE_LABELS[role]}
              </option>
            ))}
          </select>
        </label>
        <label className={LABEL}>
          Contraseña inicial (12 caracteres o más)
          <input type="password" autoComplete="new-password" className={`${INPUT} mt-0.5`} required minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </label>
        <p className="text-xs text-[var(--content-ink-dim)]">Al entrar por primera vez configurará su aplicación de códigos.</p>
        <button type="submit" className={PRIMARY} disabled={create.isPending}>
          Crear operador
        </button>
        {create.error && <p role="alert" className="text-sm text-red">{messageOf(create.error)}</p>}
        {create.isSuccess && <p role="status" className="text-sm text-green">Operador creado.</p>}
      </form>
    </Card>
  );
}
