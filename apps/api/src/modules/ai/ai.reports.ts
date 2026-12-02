import {
  AGGREGATIONS,
  CHART_META,
  CHART_TYPES,
  DIMENSION_META,
  dimensionsForScope,
  isRequester,
  MEASURE_META,
  measureSource,
  measuresForScope,
  PERSPECTIVES,
  STATS_PERIODS,
  validateWidget,
  wallClockIn,
  type Actor,
  type Aggregation,
  type ChartType,
  type DimensionKey,
  type MeasureKey,
  type ReportCatalog,
  type ReportDraft,
  type ReportDraftResponse,
  type ReportWidget,
  type StatsPeriod,
  type StatsScope,
} from "@tekzaya/shared";
import { z } from "zod";
import { catalogFor } from "../reports/reports.catalog";
import { getSettings } from "../settings/settings.service";
import { allowCall, cacheKey, remember } from "./ai.cache";
import { aiProvider } from "./ai.provider";

/** Una petición cada 3 s por persona: cada borrador es una llamada larga a Gemini. */
const MIN_INTERVAL_MS = 3_000;
const DRAFT_TTL_MS = 10 * 60_000;
/** Lo mismo que acepta un rango hecho a mano (`stats.period.ts`). */
const MAX_RANGE_DAYS = 400;

/**
 * Lo que se le pide al modelo es deliberadamente laxo: cadenas sueltas en vez de
 * enumerados. Así una sola gráfica mal formada no tira el borrador entero; lo que
 * no encaja en el catálogo se descarta después, pieza por pieza.
 */
const modelWidget = z.object({
  title: z.string().max(120).nullish(),
  chart: z.string(),
  measures: z
    .array(z.object({ key: z.string(), aggregation: z.string().nullish() }))
    .min(1)
    .max(8),
  groupBy: z.string().nullish(),
  splitBy: z.string().nullish(),
  width: z.number().int().nullish(),
});

const modelDraft = z.object({
  understood: z.boolean(),
  title: z.string().max(120).nullish(),
  scope: z.string().nullish(),
  period: z.string().nullish(),
  from: z.string().nullish(),
  to: z.string().nullish(),
  perspective: z.string().nullish(),
  widgets: z.array(modelWidget).max(16).default([]),
});
type ModelDraft = z.infer<typeof modelDraft>;
type ModelWidget = z.infer<typeof modelWidget>;

/**
 * Convierte lo que la persona describe en un reporte del constructor. La IA solo
 * elige medidas, dimensiones, gráficas y fechas del catálogo de **esta** persona;
 * los números salen después de `/reports/query`, que vuelve a validar el alcance.
 */
export async function draftReport(actor: Actor, prompt: string, now = new Date()): Promise<ReportDraftResponse> {
  const settings = await getSettings();
  if (!aiProvider().configured || !settings.aiEnabled.reportDraft) {
    return { draft: null, reason: "unavailable" };
  }
  if (!allowCall(`report-draft:${actor.id}`, MIN_INTERVAL_MS)) {
    return { draft: null, reason: "too_fast" };
  }

  const today = dayOf(now, settings.businessHours.timezone);
  const catalog = await catalogFor(actor);

  // La clave lleva a la persona y el día: el catálogo depende del rol, y "marzo" o
  // "esta semana" no significan lo mismo mañana.
  const result = await remember(
    cacheKey("report-draft", actor.id, today, prompt),
    DRAFT_TTL_MS,
    async (): Promise<ReportDraftResponse | null> => {
      const reply = await aiProvider().json({
        instruction: instructionFor(catalog, today),
        data: prompt,
        schema: modelDraft,
        timeoutMs: 20_000,
        maxOutputTokens: 2_000,
      });
      // Sin respuesta es que Gemini falló (cuota, saturación, red), no que no entendiera.
      if (!reply) return null;
      const draft = reply.understood ? sanitize(reply, catalog, actor, today) : null;
      return draft ? { draft, reason: null } : { draft: null, reason: "not_understood" };
    },
    // Un fallo del proveedor no se guarda: reintentar enseguida es justo lo que conviene.
    0,
  );

  return result ?? { draft: null, reason: "unavailable" };
}

// ── Instrucción ───────────────────────────────────────────────

function instructionFor(catalog: ReportCatalog, today: string): string {
  const measures = catalog.measures
    .map((item) => {
      const aggregations = item.aggregations?.length ? `; agregaciones: ${item.aggregations.join(", ")}` : "";
      const hint = item.hint ? ` — ${item.hint}` : "";
      return `- ${item.key}: ${item.label} (fuente ${item.source}; unidad ${item.unit}${aggregations})${hint}`;
    })
    .join("\n");

  const dimensions = catalog.dimensions
    .map((item) => `- ${item.key}: ${item.label} (fuentes: ${item.sources.join(", ")})`)
    .join("\n");

  const charts = CHART_TYPES.map((type) => {
    const meta = CHART_META[type];
    const rules = [
      `${meta.measures[0]}-${meta.measures[1]} medidas`,
      `${meta.dimensions[0]}-${meta.dimensions[1]} dimensiones`,
      meta.time === "required" ? "groupBy debe ser time" : "",
      meta.time === "forbidden" ? "no admite time" : "",
      meta.fixedDimension ? `groupBy debe ser ${meta.fixedDimension}` : "",
      meta.maxSlices ? `máximo ${meta.maxSlices} porciones` : "",
    ].filter(Boolean);
    return `- ${type}: ${meta.label} (${rules.join("; ")})`;
  }).join("\n");

  const scopes = allowedScopes(catalog).join(", ");
  const incidents = catalog.measures.some((item) => item.key === "incidents_detected")
    ? '"Incidentes" significa incidentes masivos detectados: la medida incidents_detected.\n'
    : "";

  return (
    "Eres el asistente de reportes de un sistema interno de tickets de soporte y mantenimiento. " +
    "La persona describe en español el reporte que quiere y tú lo traduces a gráficas usando " +
    "EXCLUSIVAMENTE las claves de los catálogos siguientes. No calculas ningún número.\n\n" +
    `Medidas disponibles:\n${measures}\n\n` +
    `Dimensiones disponibles (groupBy y splitBy):\n${dimensions}\n\n` +
    `Tipos de gráfica:\n${charts}\n\n` +
    "Reglas:\n" +
    "- Las medidas y dimensiones de una gráfica son de una sola fuente.\n" +
    "- Varias medidas en una gráfica (salvo table y radar) comparten unidad.\n" +
    "- Un total o recuento simple va en una tarjeta kpi, una por medida.\n" +
    "- La evolución en el tiempo va en line o area con groupBy time.\n" +
    "- Un reparto va en donut o bar; un ranking, en hbar.\n" +
    "- Si pide varias medidas de la misma fuente y unidad en un gráfico («creados y resueltos», " +
    "«X frente a Y», «X vs Y», «comparar X con Y»), van JUNTAS en UNA sola gráfica con varias medidas " +
    "(line/area si es en el tiempo, bar si es por una dimensión), nunca una gráfica por medida. " +
    'Ejemplo: «gráfico de tickets creados y resueltos» → {chart: "area", measures: [{key: "created"}, ' +
    '{key: "resolved"}], groupBy: "time"}.\n' +
    "- Añade como mucho una o dos gráficas de contexto que ayuden a leer lo pedido. Entre 1 y 6 gráficas.\n" +
    "- Las agregaciones (avg, median, p90) solo en las medidas que las listan.\n" +
    incidents +
    `\nFecha de hoy: ${today}. Períodos:\n` +
    "- day, week, month, year son el día, la semana, el mes o el año EN CURSO.\n" +
    "- Cualquier otra ventana (un mes pasado, un trimestre, «últimos 15 días») es range con from y to " +
    "en formato AAAA-MM-DD, ambos inclusive. Un mes sin año es el más reciente que ya empezó. " +
    "to nunca pasa de hoy.\n" +
    "- Si no se menciona período, usa month.\n" +
    `\nAlcance (scope): uno de ${scopes}. Usa "me" solo si la persona habla de sus propios tickets ` +
    "(«mis tickets», «lo que yo resolví»); si no, omítelo.\n" +
    "Perspectiva (perspective, solo con scope me): agent si habla de lo que atendió, requester si habla de lo que pidió.\n\n" +
    "Devuelve JSON con {understood, title, scope, period, from, to, perspective, widgets}. " +
    "Cada widget es {title, chart, measures: [{key, aggregation}], groupBy, splitBy, width}; " +
    "width es 1, 2 o 3 tercios del ancho. title es un nombre corto en español para el reporte y para cada gráfica. " +
    "Si el texto no pide un reporte o no encaja con ninguna medida, devuelve understood false y widgets vacío."
  );
}

// ── Saneado contra el catálogo ────────────────────────────────

/** "user" necesita elegir a alguien, y eso se hace a mano en el selector. */
function allowedScopes(catalog: ReportCatalog): StatsScope[] {
  return catalog.maxScope === "me" ? ["me"] : [catalog.maxScope, "me"];
}

/**
 * Lo que vuelve de Gemini es una propuesta. Se queda solo lo que esta persona
 * podría haber armado a mano en el constructor: medidas y dimensiones de su
 * catálogo, gráficas que pasan `validateWidget` y fechas que no están en el futuro.
 */
export function sanitize(
  reply: ModelDraft,
  catalog: ReportCatalog,
  actor: Actor,
  today: string,
): ReportDraft | null {
  const scope: StatsScope =
    reply.scope && (allowedScopes(catalog) as string[]).includes(reply.scope)
      ? (reply.scope as StatsScope)
      : catalog.maxScope;

  // El catálogo viene recortado para el alcance máximo; uno personal ofrece menos.
  const inScope = new Set<string>(measuresForScope(scope));
  const measures = new Set<string>(catalog.measures.map((item) => item.key).filter((key) => inScope.has(key)));
  const dimsInScope = new Set<string>(dimensionsForScope(scope, catalog.canPickPerson));
  const dimensions = new Set<string>(
    catalog.dimensions.map((item) => item.key).filter((key) => dimsInScope.has(key)),
  );

  const limit = Math.min(catalog.limits.maxWidgetsPerReport, 12);
  const built: ReportWidget[] = [];
  for (const candidate of reply.widgets) {
    if (built.length >= limit) break;
    const widget = widgetFrom(candidate, built.length, measures, dimensions);
    if (widget) built.push(widget);
  }
  const widgets = mergeComparable(built).map((widget, index) => ({ ...widget, id: `ai${index + 1}` }));
  if (widgets.length === 0) return null;

  const perspective =
    scope === "me" && !isRequester(actor) && (PERSPECTIVES as readonly string[]).includes(reply.perspective ?? "")
      ? (reply.perspective as ReportDraft["perspective"])
      : undefined;

  return {
    title: reply.title?.trim().slice(0, 80) || "Reporte con IA",
    scope,
    ...periodFrom(reply, today),
    ...(perspective ? { perspective } : {}),
    widgets,
  };
}

function widgetFrom(
  candidate: ModelWidget,
  position: number,
  allowedMeasures: Set<string>,
  allowedDimensions: Set<string>,
): ReportWidget | null {
  if (!(CHART_TYPES as readonly string[]).includes(candidate.chart)) return null;
  const chart = candidate.chart as ChartType;
  const meta = CHART_META[chart];

  const picked = candidate.measures.filter((item) => allowedMeasures.has(item.key));
  if (picked.length === 0) return null;

  // La fuente la marca la primera medida; las de otra fuente no caben en la misma gráfica.
  const source = measureSource(picked[0]!.key as MeasureKey);
  const measures = picked
    .filter((item) => measureSource(item.key as MeasureKey) === source)
    .slice(0, meta.measures[1])
    .map((item) => {
      const key = item.key as MeasureKey;
      const aggregation = item.aggregation as Aggregation | undefined;
      const valid =
        aggregation &&
        (AGGREGATIONS as readonly string[]).includes(aggregation) &&
        MEASURE_META[key].aggregations?.includes(aggregation);
      return valid ? { key, aggregation } : { key };
    });

  const dimension = (value: string | null | undefined): DimensionKey | undefined =>
    value && allowedDimensions.has(value) ? (value as DimensionKey) : undefined;

  let groupBy = dimension(candidate.groupBy);
  let splitBy = dimension(candidate.splitBy);

  // Arreglos que la persona haría sin pensar: una tarjeta no se agrupa, una línea
  // va por tiempo y el mapa de calor siempre es día × hora.
  if (meta.dimensions[1] === 0) {
    groupBy = undefined;
    splitBy = undefined;
  }
  if (meta.dimensions[1] < 2) splitBy = undefined;
  if (meta.time === "required" && allowedDimensions.has("time")) groupBy = "time";
  if (meta.fixedDimension && allowedDimensions.has(meta.fixedDimension)) groupBy = meta.fixedDimension;

  const fallbackTitle = MEASURE_META[measures[0]!.key].label;
  const widget: ReportWidget = {
    id: `ai${position + 1}`,
    title: candidate.title?.trim().slice(0, 80) || fallbackTitle,
    source,
    chart,
    measures,
    ...(groupBy ? { groupBy } : {}),
    ...(splitBy ? { splitBy } : {}),
    filters: {},
    sort: groupBy && DIMENSION_META[groupBy].isTime ? "chronological" : "value_desc",
    showValues: true,
    showLegend: true,
    showTarget: false,
    layout: { w: widthOf(candidate.width, chart, groupBy) },
  };

  // La última palabra es la misma regla que aplica el servidor a las gráficas hechas a mano.
  if (validateWidget(widget)) return null;
  return widget;
}

/** Gráficas que pueden llevar varias medidas sobre el mismo eje. */
const TIME_CHARTS: readonly ChartType[] = ["line", "area", "bar"];
const CATEGORY_CHARTS: readonly ChartType[] = ["bar", "hbar", "donut"];

/**
 * Aunque la instrucción lo pida, el modelo a veces dibuja «creados» y «resueltos»
 * en dos gráficas iguales. Dos gráficas con la misma agrupación, sin segmentar, de
 * la misma fuente y con la misma unidad se leen mejor como una comparativa: se
 * juntan en una sola, siempre que el resultado pase `validateWidget`.
 */
export function mergeComparable(widgets: ReportWidget[]): ReportWidget[] {
  const result: ReportWidget[] = [];
  for (const widget of widgets) {
    const index = result.findIndex((other) => canMerge(other, widget));
    if (index === -1) {
      result.push(widget);
      continue;
    }
    const merged = merge(result[index]!, widget);
    if (merged) result[index] = merged;
    else result.push(widget);
  }
  return result;
}

function canMerge(a: ReportWidget, b: ReportWidget): boolean {
  if (a.chart === "kpi" || b.chart === "kpi") return false;
  if (!a.groupBy || a.groupBy !== b.groupBy || a.splitBy || b.splitBy) return false;
  if (a.source !== b.source) return false;
  const family = DIMENSION_META[a.groupBy].isTime ? TIME_CHARTS : CATEGORY_CHARTS;
  if (!family.includes(a.chart) || !family.includes(b.chart)) return false;
  const keys = new Set(a.measures.map((item) => `${item.key}:${item.aggregation ?? ""}`));
  return b.measures.every((item) => !keys.has(`${item.key}:${item.aggregation ?? ""}`));
}

function merge(a: ReportWidget, b: ReportWidget): ReportWidget | null {
  const isTime = DIMENSION_META[a.groupBy!].isTime;
  // Las barras horizontales y la dona solo admiten una medida: la comparativa va en barras.
  const chart: ChartType = isTime ? a.chart : "bar";
  const measures = [...a.measures, ...b.measures];
  const candidate: ReportWidget = {
    ...a,
    chart,
    measures,
    title: comparisonTitle(measures.map((item) => MEASURE_META[item.key].label)),
    layout: { w: isTime ? 3 : Math.max(2, a.layout.w, b.layout.w) as 2 | 3 },
  };
  return validateWidget(candidate) ? null : candidate;
}

/** «Tickets creados», «Tickets resueltos» → «Tickets creados frente a resueltos». */
function comparisonTitle(labels: string[]): string {
  const first = labels[0]!.split(" ")[0]!;
  const shared = labels.every((label) => label.startsWith(`${first} `));
  const rest = labels.slice(1).map((label) => (shared ? label.slice(first.length + 1) : label));
  return [labels[0], ...rest].join(" frente a ").slice(0, 80);
}

function widthOf(width: number | null | undefined, chart: ChartType, groupBy?: DimensionKey): 1 | 2 | 3 {
  if (width === 1 || width === 2 || width === 3) return width;
  if (chart === "kpi") return 1;
  return groupBy && DIMENSION_META[groupBy].isTime ? 3 : 1;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function isDay(value: string | null | undefined): value is string {
  if (!value || !ISO_DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Un rango que no se puede pedir (futuro, al revés, demasiado largo) no se manda
 * a la pantalla para que falle allí: se cae al mes en curso, que es lo que el
 * selector muestra por defecto.
 */
function periodFrom(reply: ModelDraft, today: string): Pick<ReportDraft, "period" | "from" | "to"> {
  const period = (STATS_PERIODS as readonly string[]).includes(reply.period ?? "")
    ? (reply.period as StatsPeriod)
    : "month";
  if (period !== "range") return { period };

  if (!isDay(reply.from) || !isDay(reply.to)) return { period: "month" };
  const from = reply.from;
  const to = reply.to > today ? today : reply.to;
  if (from > today || from > to) return { period: "month" };

  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (days > MAX_RANGE_DAYS) return { period: "month" };

  return { period, from, to };
}

function dayOf(instant: Date, zone: string): string {
  const clock = wallClockIn(instant, zone);
  return `${clock.year}-${String(clock.month).padStart(2, "0")}-${String(clock.day).padStart(2, "0")}`;
}
