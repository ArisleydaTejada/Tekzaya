import { canGrantPrivileges, roleFitsArea, type Area, type Role } from "@tekzaya/shared";
import { useId } from "react";
import { useAuth } from "../auth/AuthContext";
import { oneOf } from "../lib/oneOf";

export type RoleChoice = { role: Role; isAreaSupervisor: boolean; hasGlobalReadAccess: boolean };

const ROLE_CHOICES = ["requester", "employee", "supervisor", "hr", "admin"] as const;

/** Al elegir un área que no atiende tickets, el rol de empleado no cabe: pasa a solicitante. */
export function roleForArea(current: RoleChoice, area: Area | undefined): RoleChoice {
  if (!area || roleFitsArea(current, area.receivesTickets)) return current;

  return { role: "requester", isAreaSupervisor: false, hasGlobalReadAccess: false };
}

/**
 * Rol efectivo = rol base + banderas (spec §4.2), en una sola lista:
 * componer a mano "supervisor de RRHH" invita al error.
 */
export function RolePicker({
  role,
  isAreaSupervisor,
  hasGlobalReadAccess,
  areaReceivesTickets,
  error,
  onChange,
}: {
  role: Role;
  isAreaSupervisor: boolean;
  hasGlobalReadAccess: boolean;
  /** En un área que no atiende tickets, empleado y supervisor no tienen nada que atender. */
  areaReceivesTickets: boolean;
  error?: string | undefined;
  onChange: (next: RoleChoice) => void;
}) {
  const { me } = useAuth();
  const id = useId();
  // RRHH no reparte privilegios: con el rol de administrador o la lectura global podría
  // nombrarse a sí misma. El servidor lo rechaza igualmente.
  const mayGrant = Boolean(me && canGrantPrivileges(me));

  const current =
    role === "admin"
      ? "admin"
      : role === "requester"
        ? "requester"
        : hasGlobalReadAccess
        ? "hr"
        : isAreaSupervisor
          ? "supervisor"
          : "employee";

  const options = {
    employee: { role: "employee" as const, isAreaSupervisor: false, hasGlobalReadAccess: false },
    requester: { role: "requester" as const, isAreaSupervisor: false, hasGlobalReadAccess: false },
    supervisor: { role: "employee" as const, isAreaSupervisor: true, hasGlobalReadAccess: false },
    hr: { role: "employee" as const, isAreaSupervisor: true, hasGlobalReadAccess: true },
    admin: { role: "admin" as const, isAreaSupervisor: false, hasGlobalReadAccess: false },
  };

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-[var(--content-ink-dim)]">
        Rol
      </label>
      <select
        id={id}
        value={current}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          const choice = oneOf(ROLE_CHOICES, event.target.value);

          if (choice) onChange(options[choice]);
        }}
        className={`w-full rounded-lg border bg-[var(--content-bg)] px-3 py-2 text-sm text-[var(--content-ink)] ${
          error ? "border-red" : "border-[var(--field-border)]"
        }`}
      >
        <option value="requester">Solicitante</option>
        <option value="employee" disabled={!areaReceivesTickets}>
          Empleado
        </option>
        <option value="supervisor" disabled={!areaReceivesTickets}>
          Supervisor de área
        </option>
        <option value="hr" disabled={!areaReceivesTickets || (!mayGrant && current !== "hr")}>
          Supervisor de RRHH (lectura global)
        </option>
        <option value="admin" disabled={!mayGrant && current !== "admin"}>
          Administrador
        </option>
      </select>
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-xs text-red">
          {error}
        </p>
      )}
      {!error && !areaReceivesTickets && (
        <p className="mt-1.5 text-xs text-[var(--content-ink-dim)]">
          Esta área no atiende tickets: quien está en ella solo pide ayuda.
        </p>
      )}
      {!error && areaReceivesTickets && current === "requester" && (
        <p className="mt-1.5 text-xs text-[var(--content-ink-dim)]">
          Solo crea tickets y sigue los suyos. No atiende los tickets de su área.
        </p>
      )}
      {!mayGrant && (
        <p className="mt-1.5 text-xs text-[var(--content-ink-dim)]">
          Nombrar administradores o conceder la lectura global es cosa del administrador.
        </p>
      )}
    </div>
  );
}

