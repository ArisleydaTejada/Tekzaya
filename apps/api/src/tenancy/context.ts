import { AsyncLocalStorage } from "node:async_hooks";
import { Types } from "mongoose";
import { env } from "../config/env";

/**
 * De qué empresa son los datos que toca el código que corre ahora. Lo fija el
 * middleware `resolveTenant` en cada petición, el socket en cada evento y los
 * jobs al recorrer las empresas; los servicios lo leen de aquí sin recibirlo
 * como parámetro (plan SaaS §3.2).
 *
 * `platform` es el modo que cruza empresas a propósito: la consola, las
 * migraciones y la semilla. No existe un modo "sin filtro" por omisión.
 */
export type TenancyScope =
  | { kind: "tenant"; tenantId: Types.ObjectId }
  | { kind: "platform" };

const storage = new AsyncLocalStorage<TenancyScope>();

/** Solo en pruebas: la empresa con la que corre el código que no abrió contexto. */
let testScope: TenancyScope | null = null;

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

/**
 * Ojo: una consulta de mongoose no corre al crearla sino al esperarla. Dentro de
 * `fn` hay que esperarla (`async () => await Model.find()`); devolverla sin más
 * la ejecutaría fuera del contexto.
 */
export function runAsTenant<T>(tenantId: Types.ObjectId | string, fn: () => T): T {
  return storage.run({ kind: "tenant", tenantId: toObjectId(tenantId) }, fn);
}

export function runAsPlatform<T>(fn: () => T): T {
  return storage.run({ kind: "platform" }, fn);
}

export function currentScope(): TenancyScope | undefined {
  return storage.getStore() ?? testScope ?? undefined;
}

/** La empresa en curso, o `null` en modo plataforma o sin contexto. */
export function currentTenantId(): Types.ObjectId | null {
  const scope = currentScope();
  return scope?.kind === "tenant" ? scope.tenantId : null;
}

export class MissingTenantError extends Error {
  constructor(what: string) {
    super(`${what} sin empresa en contexto: abre uno con runAsTenant o runAsPlatform`);
    this.name = "MissingTenantError";
  }
}

/** Para lo que solo tiene sentido dentro de una empresa: contadores, carpetas, salas. */
export function requireTenantId(what = "Operación"): Types.ObjectId {
  const tenantId = currentTenantId();
  if (!tenantId) throw new MissingTenantError(what);
  return tenantId;
}

/**
 * Las pruebas llaman a los modelos directamente cientos de veces; abrir un
 * contexto en cada una no prueba nada. Fuera de `NODE_ENV=test` no existe.
 */
export function setTestTenant(tenantId: Types.ObjectId | string | null): void {
  if (env.NODE_ENV !== "test") throw new Error("setTestTenant solo existe en las pruebas");
  testScope = tenantId ? { kind: "tenant", tenantId: toObjectId(tenantId) } : null;
}
