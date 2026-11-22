import mongoose from "mongoose";
import { Tenant } from "../models/tenant.model";
import { tenantScopedModels } from "./tenantPlugin";

/** La clave de un índice como texto. Los de texto se guardan como `_fts`: se comparan por sus campos. */
function signature(key: Record<string, unknown>, weights?: Record<string, unknown>): string {
  const textFields = key["_fts"] === "text" && weights
    ? Object.keys(weights)
    : Object.keys(key).filter((field) => key[field] === "text");
  if (textFields.length) return JSON.stringify(Object.fromEntries(textFields.sort().map((f) => [f, "text"])));
  return JSON.stringify(key);
}

/**
 * Deja los índices de cada colección como los declara el código: quita los que
 * ya no existen (los únicos globales de antes de la multiempresa, como `email_1`)
 * y crea los que faltan. Lo usan la migración y la semilla.
 *
 * No usa `syncIndexes`: con MongoDB 9 cada índice trae `collation: simple` y
 * mongoose lo da por distinto, así que los recrearía todos en cada pasada. Aquí
 * se compara solo la clave.
 */
export async function alignIndexes(log: (line: string) => void = () => undefined): Promise<void> {
  for (const model of [Tenant as unknown as mongoose.Model<unknown>, ...tenantScopedModels()]) {
    const wanted = new Set(model.schema.indexes().map(([key]) => signature(key as Record<string, unknown>)));
    const existing = await model.collection.indexes().catch(() => []);
    const dropped: string[] = [];
    for (const index of existing) {
      if (index.name === "_id_" || wanted.has(signature(index.key, index["weights"] as Record<string, unknown>))) continue;
      await model.collection.dropIndex(index.name!);
      dropped.push(index.name!);
    }
    await model.createIndexes();
    if (dropped.length) log(`  ${model.collection.collectionName}: quitados ${dropped.join(", ")}`);
  }
}
