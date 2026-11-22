import type { CounterKind } from "@tekzaya/shared";
import { model, Schema } from "mongoose";
import { requireTenantId } from "../tenancy/context";
import { tenantPlugin } from "../tenancy/tenantPlugin";

const counterSchema = new Schema({
  _id: { type: String, required: true },
  seq: { type: Number, required: true, default: 0 },
});

counterSchema.plugin(tenantPlugin);
export const Counter = model("Counter", counterSchema, "counters");

/**
 * Guarda en `seq` el instante, en ms, al que corresponden las fechas sembradas.
 * Es de la plataforma, no de una empresa: la semilla fecha a todas a la vez, así
 * que se lee y se escribe con `Counter.collection`, sin el filtro de empresa.
 */
export const SEED_CLOCK_ID = "seedClock";

/** `_id` de una secuencia: cada empresa lleva la suya y empieza en 1 (plan SaaS §3.5). */
export function counterId(kind: CounterKind): string {
  return `${String(requireTenantId("Contador"))}:${kind}`;
}

/**
 * Reserva el siguiente número de una secuencia de forma atómica: sin huecos ni
 * duplicados. Cada tipo (`ticket`, `asset`, `work_order`, `spare_part`) lleva la
 * suya dentro de cada empresa.
 */
export async function nextNumber(kind: CounterKind): Promise<number> {
  const reserve = () =>
    Counter.findByIdAndUpdate(counterId(kind), { $inc: { seq: 1 } }, { returnDocument: "after", upsert: true }).lean();
  try {
    return (await reserve())!.seq;
  } catch (error) {
    // Dos primeras reservas a la vez crean el contador las dos y una choca con la
    // otra. MongoDB no la reintenta solo porque el filtro lleva también
    // `tenantId`; el segundo intento ya encuentra el documento y suma.
    if ((error as { code?: number }).code !== 11000) throw error;
    return (await reserve())!.seq;
  }
}
