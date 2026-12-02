import {
  createReportInput,
  reportExportAllInput,
  reportQueryInput,
  reportTicketsQuery,
  reportWorkOrdersQuery,
  updateReportInput,
  type Actor,
  type CreateReportInput,
  type ReportExportAllInput,
  type ReportQueryInput,
  type ReportTicketsQuery,
  type ReportWorkOrdersQuery,
  type SavedReportList,
  type UpdateReportInput,
} from "@tekzaya/shared";
import { Router } from "express";
import { validateBody, validateQuery } from "../../middleware/validate";
import { getSettings } from "../settings/settings.service";
import { csvFile, sendCsv } from "../tickets/ticket.csv";
import { routeParam } from "../tickets/ticket.access";
import { PERIOD_FILE_LABEL, resolveRange } from "../stats/stats.period";
import { catalogFor } from "./reports.catalog";
import { chartTable, chartToCsv, ticketRowsToCsv } from "./reports.csv";
import { buildXlsx, type XlsxSheet } from "./xlsx";
import { runWidget } from "./reports.query";
import {
  createReport,
  deleteReport,
  duplicateReport,
  getReport,
  listReports,
  updateReport,
} from "./reports.saved";
import { effectivePerspective, resolveListScope, resolveScope } from "./reports.scope";
import { canReportMaintenance } from "./reports.maintenance";
import { buildResponse, listTicketsOfPeriod } from "./reports.tickets";
import { listWorkOrdersOfPeriod } from "./reports.workOrders";
import { AppError } from "../../middleware/errors";
import { requireFeature } from "../billing/guard";

const router = Router();

/**
 * Las plantillas son de todos los planes; armar, guardar y editar reportes
 * propios, del Profesional en adelante (plan SaaS §4.2).
 */
const customReports = requireFeature("customReports");

/**
 * Alcance y ventana, resueltos **desde la sesión** en cada consulta. Es el punto que
 * sostiene toda la sección: el `areaId` y el `userId` del payload son una petición, y
 * `resolveScope` responde 403 si piden más de lo que el rol concede (spec §7.8.1).
 */
async function context(
  query: { scope: string; period: string } & Record<string, unknown>,
  actor: Actor,
  /** La lista de tickets llega más lejos que las gráficas; ver `resolveListScope`. */
  kind: "charts" | "list" = "charts",
) {
  const scope =
    kind === "list"
      ? await resolveListScope(query as never, actor)
      : await resolveScope(query as never, actor);
  const settings = await getSettings();
  return { scope, range: resolveRange(query as never, settings.businessHours, new Date()) };
}

// ── Catálogo y plantillas (spec §7.8.1, §7.8.7) ───────────────

router.get("/reports/catalog", async (_req, res) => {
  res.json(await catalogFor(res.locals.actor));
});

// ── Reportes guardados (spec §7.8.8) ──────────────────────────
// Se declaran antes de `/reports/:id` para que "catalog", "query" y "tickets" no se
// lean como identificadores de reporte.

router.get("/reports", async (_req, res) => {
  const response: SavedReportList = { items: await listReports(res.locals.actor) };
  res.json(response);
});

router.post("/reports", customReports, validateBody(createReportInput), async (req, res) => {
  res.status(201).json(await createReport(req.body as CreateReportInput, res.locals.actor));
});

// ── Una gráfica: `POST /reports/query` ────────────────────────

/**
 * Una consulta por gráfica (spec §7.8.8, rendimiento): cada tarjeta pide la suya y
 * muestra su propio esqueleto de carga, así que un fallo en una no deja la página en
 * blanco. Es `POST` porque la definición de la gráfica no cabe en una cadena de
 * consulta sin volverse ilegible.
 */
router.post("/reports/query", validateBody(reportQueryInput), async (req, res) => {
  const actor = res.locals.actor as Actor;
  const input = req.body as ReportQueryInput;
  const { scope, range } = await context(input as never, actor);

  res.json(
    await runWidget({
      actor,
      widget: input.widget,
      scope,
      perspective: effectivePerspective(scope, input.widget.perspective, actor),
      range,
      now: new Date(),
    }),
  );
});

// ── Lista de tickets del período (spec §7.8.9) ────────────────

router.get("/reports/tickets", validateQuery(reportTicketsQuery), async (_req, res) => {
  const actor = res.locals.actor as Actor;
  const query = res.locals.query as ReportTicketsQuery;
  const { scope, range } = await context(query as never, actor, "list");
  const now = new Date();
  const perspective = effectivePerspective(scope, undefined, actor);

  const result = await listTicketsOfPeriod(query, scope, perspective, actor, range, now);
  res.json(buildResponse(result, query, scope, range));
});

// ── Órdenes de trabajo del período (plan A6) ──────────────────

/**
 * La lista de debajo de un reporte de mantenimiento. Usa el alcance de las
 * gráficas, no el de la lista de tickets: no hay conversaciones que leer por
 * ser del área, y lo que se cuenta arriba es lo que se lista abajo.
 */
router.get("/reports/work-orders", validateQuery(reportWorkOrdersQuery), async (_req, res) => {
  const actor = res.locals.actor as Actor;
  if (!(await canReportMaintenance(actor))) {
    throw new AppError(403, "forbidden", "Los reportes de mantenimiento son de las áreas que mantienen equipos");
  }
  const query = res.locals.query as ReportWorkOrdersQuery;
  const { scope, range } = await context(query as never, actor);
  res.json(await listWorkOrdersOfPeriod(query, scope, range, actor));
});

/**
 * El CSV lo genera siempre el servidor, con los mismos filtros y el mismo alcance que
 * la tabla, y con todas las filas en vez de la página a la vista (spec §7.8.9).
 */
router.get("/reports/tickets/export", validateQuery(reportTicketsQuery), async (_req, res) => {
  const actor = res.locals.actor as Actor;
  const query = res.locals.query as ReportTicketsQuery;
  const { scope, range } = await context(query as never, actor, "list");

  const result = await listTicketsOfPeriod(
    query,
    scope,
    effectivePerspective(scope, undefined, actor),
    actor,
    range,
    new Date(),
    { all: true },
  );

  sendCsv(
    res,
    `tekzaya-reporte-tickets-${PERIOD_FILE_LABEL[range.period]}`,
    csvFile(ticketRowsToCsv(result.items, query.columns)),
  );
});

/** Los datos de una gráfica en CSV, desde su menú `⋯` (spec §7.8.8). */
router.post("/reports/query/export", validateBody(reportQueryInput), async (req, res) => {
  const actor = res.locals.actor as Actor;
  const input = req.body as ReportQueryInput;
  const { scope, range } = await context(input as never, actor);

  const result = await runWidget({
    actor,
    widget: input.widget,
    scope,
    perspective: effectivePerspective(scope, input.widget.perspective, actor),
    range,
    now: new Date(),
  });

  sendCsv(res, "tekzaya-grafica", csvFile(chartToCsv(result, input.widget.title)));
});

/**
 * Todas las gráficas del reporte en un libro de Excel, una hoja por gráfica con su
 * título arriba y la tabla debajo. La que no se puede calcular conserva su hoja con
 * una nota en vez de tumbar el archivo entero, igual que en pantalla.
 */
router.post("/reports/query/export-xlsx", validateBody(reportExportAllInput), async (req, res) => {
  const actor = res.locals.actor as Actor;
  const input = req.body as ReportExportAllInput;
  const { scope, range } = await context(input as never, actor);
  const now = new Date();

  const sheets = await Promise.all(
    input.widgets.map(async (widget): Promise<XlsxSheet> => {
      try {
        const result = await runWidget({
          actor,
          widget,
          scope,
          perspective: effectivePerspective(scope, widget.perspective, actor),
          range,
          now,
        });
        const { header, rows } = chartTable(result);

        return { name: widget.title, rows: [[widget.title], [], header, ...rows], boldRows: [0, 2] };
      } catch (cause) {
        if (!(cause instanceof AppError)) throw cause;

        return { name: widget.title, rows: [[widget.title], ["No se pudo calcular esta gráfica"]], boldRows: [0] };
      }
    }),
  );

  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="tekzaya-reporte-${PERIOD_FILE_LABEL[range.period]}-${stamp}.xlsx"`,
  );
  res.send(buildXlsx(sheets));
});

router.get("/reports/:id", async (_req, res) => {
  res.json(await getReport(routeParam(_req.params["id"]), res.locals.actor));
});

router.put("/reports/:id", customReports, validateBody(updateReportInput), async (req, res) => {
  const updated = await updateReport(
    routeParam(req.params["id"]),
    req.body as UpdateReportInput,
    res.locals.actor,
  );
  res.json(updated);
});

router.post("/reports/:id/duplicate", customReports, async (req, res) => {
  res.status(201).json(await duplicateReport(routeParam(req.params["id"]), res.locals.actor));
});

router.delete("/reports/:id", async (req, res) => {
  await deleteReport(routeParam(req.params["id"]), res.locals.actor);
  res.status(204).end();
});

export default router;
