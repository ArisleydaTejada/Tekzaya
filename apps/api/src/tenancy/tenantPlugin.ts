import mongoose, {
  Schema,
  Types,
  type Aggregate,
  type MongooseDefaultQueryMiddleware,
  type PipelineStage,
  type Query,
} from "mongoose";
import { currentScope, MissingTenantError } from "./context";

/**
 * La pieza que hace segura la base compartida (plan SaaS §3.3). Todo modelo de
 * datos de una empresa la lleva, y con ella:
 *
 * - cada consulta, actualización, borrado y agregación se filtra por la empresa
 *   del contexto, sin que el código de la ruta tenga que acordarse;
 * - cada documento nuevo recibe su `tenantId`, y uno de otra empresa se rechaza;
 * - **sin contexto, falla**. Una consulta sin filtro nunca es el comportamiento
 *   por omisión: quien quiera cruzar empresas lo pide con `runAsPlatform`.
 */

const QUERY_OPS = [
  "countDocuments",
  "distinct",
  "estimatedDocumentCount",
  "find",
  "findOne",
  "findOneAndDelete",
  "findOneAndReplace",
  "findOneAndUpdate",
  "replaceOne",
  "updateMany",
  "updateOne",
  "deleteMany",
  "deleteOne",
] as const satisfies readonly MongooseDefaultQueryMiddleware[];

/** Esquemas con el plugin; de ellos sale qué colecciones filtrar en un `$lookup`. */
const scopedSchemas = new WeakSet<Schema>();

/** Los modelos con datos de empresa; la migración y el borrado de una empresa los recorren. */
export function tenantScopedModels(): mongoose.Model<unknown>[] {
  return Object.values(mongoose.models).filter((model) => scopedSchemas.has(model.schema));
}

function scopedCollections(): Set<string> {
  return new Set(tenantScopedModels().map((model) => model.collection.collectionName));
}

/** `null` en modo plataforma: no se filtra. Sin contexto, error. */
function tenantFilterFor(what: string): Types.ObjectId | null {
  const scope = currentScope();
  if (!scope) throw new MissingTenantError(what);
  return scope.kind === "tenant" ? scope.tenantId : null;
}

/** Etapas que MongoDB exige en primera posición: el filtro va justo después. */
const FIRST_ONLY = ["$geoNear", "$search", "$searchMeta", "$vectorSearch", "$collStats", "$indexStats"];

/** Filtra un pipeline y los `$lookup`/`$unionWith` que contiene, a cualquier profundidad. */
export function scopePipeline(pipeline: PipelineStage[], tenantId: Types.ObjectId, collections: Set<string>): void {
  const first = pipeline[0] as Record<string, unknown> | undefined;
  if (first && "$match" in first) {
    // Se funde con el primer `$match` en vez de anteponer otro: un `$text` solo
    // se admite en la primera etapa.
    const match = first["$match"] as Record<string, unknown>;
    first["$match"] = "tenantId" in match ? { $and: [match, { tenantId }] } : { ...match, tenantId };
  } else if (first && FIRST_ONLY.some((stage) => stage in first)) {
    pipeline.splice(1, 0, { $match: { tenantId } });
  } else {
    pipeline.unshift({ $match: { tenantId } });
  }
  scopeJoins(pipeline, tenantId, collections);
}

/** Lo que trae documentos de otra colección también se filtra. */
function scopeJoins(pipeline: PipelineStage[], tenantId: Types.ObjectId, collections: Set<string>): void {
  for (const stage of pipeline as unknown as Record<string, unknown>[]) {
    for (const key of ["$lookup", "$unionWith"]) {
      const spec = stage[key];
      if (!spec) continue;
      if (typeof spec === "string") {
        // `{ $unionWith: "coleccion" }` en su forma corta.
        if (collections.has(spec)) stage[key] = { coll: spec, pipeline: [{ $match: { tenantId } }] };
        continue;
      }
      const lookup = spec as { from?: string; coll?: string; pipeline?: PipelineStage[] };
      const target = lookup.from ?? lookup.coll;
      if (!target || !collections.has(target)) continue;
      lookup.pipeline = lookup.pipeline ? [...lookup.pipeline] : [];
      scopePipeline(lookup.pipeline, tenantId, collections);
    }
    const facet = stage["$facet"] as Record<string, PipelineStage[]> | undefined;
    // Lo que entra en un `$facet` ya está filtrado; solo sus uniones necesitan el filtro.
    if (facet) for (const branch of Object.values(facet)) scopeJoins(branch, tenantId, collections);
  }
}

function assignTenant(doc: { tenantId?: unknown }, tenantId: Types.ObjectId, model: string): void {
  if (doc.tenantId == null) {
    doc.tenantId = tenantId;
    return;
  }
  if (!tenantId.equals(String(doc.tenantId))) {
    throw new Error(`Documento de ${model} de otra empresa: no se guarda`);
  }
}

export function tenantPlugin(schema: Schema): void {
  scopedSchemas.add(schema);
  schema.add({
    tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true, index: true, immutable: true },
  });

  schema.pre([...QUERY_OPS], function (this: Query<unknown, unknown> & { op?: string }) {
    const tenantId = tenantFilterFor(`${this.op} en ${this.model.modelName}`);
    if (!tenantId) return;
    if (this.op === "estimatedDocumentCount") {
      throw new Error("estimatedDocumentCount cuenta todas las empresas: usa countDocuments");
    }
    // No con `where()`: mongoose no pisa una condición que ya está, y un
    // `{ tenantId: <otra empresa> }` en el filtro se quedaría como vino.
    const filter = this.getFilter();
    this.setQuery("tenantId" in filter ? { $and: [filter, { tenantId }] } : { ...filter, tenantId });
    // Un reemplazo pisa el documento entero: sin esto, el nuevo quedaría sin empresa.
    if (this.op === "replaceOne" || this.op === "findOneAndReplace") {
      const replacement = this.getUpdate() as Record<string, unknown> | null;
      if (replacement) replacement["tenantId"] = tenantId;
    }
  });

  schema.pre("aggregate", function (this: Aggregate<unknown>) {
    const tenantId = tenantFilterFor(`aggregate en ${this.model().modelName}`);
    if (!tenantId) return;
    scopePipeline(this.pipeline(), tenantId, scopedCollections());
  });

  schema.pre("validate", function (this: mongoose.Document & { tenantId?: unknown }) {
    const model = (this.constructor as mongoose.Model<unknown>).modelName;
    const tenantId = tenantFilterFor(`Guardar ${model}`);
    // En modo plataforma el documento debe traer su empresa; `required` lo exige.
    if (!tenantId) return;
    if (this.isNew) {
      assignTenant(this, tenantId, model);
      return;
    }
    // Uno que ya existe salió de una consulta filtrada; si trae su empresa, se
    // comprueba igual. Si la proyección la dejó fuera, no se toca: es inmutable.
    if (this.isSelected("tenantId") && this.tenantId != null) assignTenant(this, tenantId, model);
  });

  schema.pre("insertMany", function (this: mongoose.Model<unknown>, docs: unknown) {
    const tenantId = tenantFilterFor(`insertMany en ${this.modelName}`);
    if (!tenantId) return;
    const list = (Array.isArray(docs) ? docs : [docs]) as { tenantId?: unknown }[];
    for (const doc of list) assignTenant(doc, tenantId, this.modelName);
  });

  schema.pre("bulkWrite", function () {
    // Nadie lo usa; si alguien lo hace, que no se salte el filtro sin darse cuenta.
    throw new Error("bulkWrite no se filtra por empresa: usa las operaciones del modelo");
  });
}
