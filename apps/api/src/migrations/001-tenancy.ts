import { COUNTER_KINDS } from "@tekzaya/shared";
import { readdir, mkdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import mongoose, { Types } from "mongoose";
import { env, uploadDir } from "../config/env";
// Se importan todos los modelos para que queden registrados y la migración los recorra.
import "../models/area.model";
import { Counter } from "../models/counter.model";
import "../models/maintenance.models";
import "../models/message.model";
import "../models/report.model";
import { Settings } from "../models/support.models";
import { Tenant } from "../models/tenant.model";
import "../models/ticket.model";
import "../models/user.model";
import { alignIndexes } from "../tenancy/indexes";
import { tenantScopedModels } from "../tenancy/tenantPlugin";

/**
 * Pasa una base de una sola organización a multiempresa (plan SaaS §3.6): todo lo
 * que existe queda en una empresa por defecto. Se puede correr las veces que haga
 * falta; lo que ya está migrado no se toca.
 *
 *   npm run migrate:tenancy --workspace @tekzaya/api -- --slug demo --name "Tekzaya Demo"
 */

const { values: args } = parseArgs({
  options: {
    slug: { type: "string", default: env.DEV_TENANT },
    name: { type: "string", default: "Tekzaya Demo" },
  },
});
const slug = args.slug!.toLowerCase();

/** Ajustes de antes de la multiempresa: un documento único con este `_id`. */
const LEGACY_SETTINGS_ID = "app";

const ID_FOLDER = /^[0-9a-f]{24}$/;

async function ensureTenant(): Promise<Types.ObjectId> {
  const existing = await Tenant.findOne({ slug }).lean();
  if (existing) {
    console.log(`Empresa «${slug}» ya existe (${existing._id}).`);
    return existing._id;
  }
  // La zona horaria que ya usaba la organización, si la tenía guardada.
  const legacy = await Settings.collection.findOne({ _id: LEGACY_SETTINGS_ID as never });
  const timezone =
    (legacy?.["businessHours"] as { timezone?: string } | undefined)?.timezone ?? env.COMPANY_TIMEZONE;
  const tenant = await Tenant.create({ slug, name: args.name, status: "active", timezone });
  console.log(`Empresa «${slug}» creada (${tenant._id}), zona ${timezone}.`);
  return tenant._id;
}

/** Paso 2: lo que no tiene empresa pasa a la de por defecto. */
async function tagDocuments(tenantId: Types.ObjectId): Promise<void> {
  for (const model of tenantScopedModels()) {
    const { modifiedCount } = await model.collection.updateMany(
      { tenantId: { $exists: false } },
      { $set: { tenantId } },
    );
    if (modifiedCount) console.log(`  ${model.collection.collectionName}: ${modifiedCount} documentos`);
  }
}

/** Paso 3: los contadores y los ajustes pasan a llevar la empresa en el `_id`. */
async function renameSingletons(tenantId: Types.ObjectId): Promise<void> {
  const counters = Counter.collection;
  for (const kind of COUNTER_KINDS) {
    const legacy = await counters.findOne({ _id: kind as never });
    if (!legacy) continue;
    const id = `${tenantId}:${kind}`;
    // Si ya existe el nuevo (migración a medias), se queda el mayor: nunca se repite un número.
    await counters.updateOne(
      { _id: id as never },
      { $max: { seq: legacy["seq"] as number }, $setOnInsert: { tenantId } },
      { upsert: true },
    );
    await counters.deleteOne({ _id: kind as never });
    console.log(`  contador ${kind} → ${id} (${legacy["seq"]})`);
  }

  const settings = Settings.collection;
  const legacy = await settings.findOne({ _id: LEGACY_SETTINGS_ID as never });
  if (legacy) {
    const { _id: _old, ...rest } = legacy;
    const exists = await settings.findOne({ _id: String(tenantId) as never });
    if (!exists) await settings.insertOne({ ...rest, _id: String(tenantId) as never, tenantId });
    await settings.deleteOne({ _id: LEGACY_SETTINGS_ID as never });
    console.log(`  configuración → ${tenantId}`);
  }
}

/** Paso 4: los archivos sueltos de `uploads/` pasan a `uploads/<tenantId>/`. */
async function moveUploads(tenantId: Types.ObjectId): Promise<void> {
  const target = path.join(uploadDir, String(tenantId));
  const entries = await readdir(uploadDir, { withFileTypes: true }).catch(() => []);
  let moved = 0;
  for (const entry of entries) {
    // Las carpetas con id son de empresas ya migradas; `test` es de las pruebas.
    if (entry.isDirectory() && (ID_FOLDER.test(entry.name) || entry.name === "test")) continue;
    if (!entry.isFile() && !(entry.isDirectory() && entry.name === "avatars")) continue;
    await mkdir(target, { recursive: true });
    const destination = path.join(target, entry.name);
    if (entry.name === "avatars" && (await stat(destination).catch(() => null))) {
      // Ya había una carpeta de fotos en destino: se mueven una a una.
      for (const photo of await readdir(path.join(uploadDir, "avatars"))) {
        await rename(path.join(uploadDir, "avatars", photo), path.join(destination, photo));
        moved++;
      }
      continue;
    }
    await rename(path.join(uploadDir, entry.name), destination);
    moved++;
  }
  console.log(`  ${moved} archivos o carpetas movidos a ${target}`);
}

/** Paso 6: nada sin empresa. */
async function verify(): Promise<boolean> {
  let ok = true;
  for (const model of tenantScopedModels()) {
    const orphans = await model.collection.countDocuments({ tenantId: { $exists: false } });
    if (orphans) {
      ok = false;
      console.error(`  ${model.collection.collectionName}: ${orphans} documentos sin empresa`);
    }
  }
  return ok;
}

async function main(): Promise<void> {
  console.log(`Conectando a ${env.MONGODB_URI}`);
  // Sin índices automáticos: los cambia alignIndexes, en orden, más abajo.
  await mongoose.connect(env.MONGODB_URI, { autoIndex: false });

  const tenantId = await ensureTenant();
  console.log("Asignando empresa a los documentos…");
  await tagDocuments(tenantId);
  console.log("Contadores y configuración…");
  await renameSingletons(tenantId);
  console.log("Archivos…");
  await moveUploads(tenantId);
  console.log("Índices…");
  // Paso 5: fuera los índices únicos globales, dentro los compuestos con tenantId.
  await alignIndexes(console.log);
  console.log("Verificando…");
  const ok = await verify();

  await mongoose.disconnect();
  if (!ok) {
    console.error("La migración dejó documentos sin empresa.");
    process.exit(1);
  }
  console.log(`Listo: todo es de la empresa «${slug}».`);
}

main().catch((error: unknown) => {
  console.error("La migración falló:", error);
  process.exit(1);
});
