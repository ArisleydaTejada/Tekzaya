import type { ReportDraftResponse } from "@tekzaya/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { Settings, settingsId } from "../../models/support.models";
import { connect, disconnect, loginAs, resetDatabase, type Fixture } from "../../test/fixtures";
import { invalidateSettingsCache } from "../settings/settings.service";
import { clearCache, resetRateLimits } from "./ai.cache";
import { DisabledAiProvider, setAiProvider, type AiProvider, type AiRequest } from "./ai.provider";

let fixture: Fixture;

beforeAll(connect);
afterAll(disconnect);
beforeEach(async () => {
  fixture = await resetDatabase();
  clearCache();
  resetRateLimits();
  setAiProvider(new DisabledAiProvider());
});

/** Gemini de mentira: contesta lo que se le diga y guarda lo que se le pidió. */
class StubAiProvider implements AiProvider {
  readonly configured = true;
  readonly requests: AiRequest[] = [];

  constructor(private readonly reply: unknown) {}

  async json<T extends z.ZodType>(request: AiRequest & { schema: T }) {
    this.requests.push(request);
    if (this.reply === null) return null;
    const parsed = request.schema.safeParse(this.reply);
    return parsed.success ? parsed.data : null;
  }

  async text(request: AiRequest) {
    this.requests.push(request);
    return null;
  }
}

/** Un marzo que ya pasó, para que la prueba no dependa del día en que corre. */
const MARCH = { from: "2025-03-01", to: "2025-03-31" };

const marchReply = {
  understood: true,
  title: "Tickets e incidentes de marzo",
  period: "range",
  ...MARCH,
  widgets: [
    { title: "Tickets creados", chart: "kpi", measures: [{ key: "created" }] },
    { title: "Incidentes detectados", chart: "kpi", measures: [{ key: "incidents_detected" }] },
    { title: "Creados por día", chart: "area", measures: [{ key: "created" }], groupBy: "time" },
  ],
};

async function draftAs(email: string, prompt: string) {
  const agent = await loginAs(email);
  const response = await agent.post("/api/v1/ai/reports/draft").send({ prompt });
  return { agent, response, body: response.body as ReportDraftResponse };
}

describe("reportes a partir de una descripción", () => {
  it("sin clave de Gemini contesta «no disponible», nunca un error", async () => {
    const { response, body } = await draftAs(fixture.users.supIt.email, "tickets creados en marzo");
    expect(response.status).toBe(200);
    expect(body).toEqual({ draft: null, reason: "unavailable" });
  });

  it("apagada en Administración, tampoco llama al modelo", async () => {
    const stub = new StubAiProvider(marchReply);
    setAiProvider(stub);
    await Settings.updateOne({ _id: settingsId() }, { $set: { "aiEnabled.reportDraft": false } });
    invalidateSettingsCache();

    const { body } = await draftAs(fixture.users.supIt.email, "tickets creados en marzo");
    expect(body.reason).toBe("unavailable");
    expect(stub.requests).toHaveLength(0);
  });

  it("arma el reporte pedido y cada gráfica se puede consultar con las reglas de siempre", async () => {
    const stub = new StubAiProvider(marchReply);
    setAiProvider(stub);

    const prompt = "quiero ver cuántos tickets se han creado y cuántos han sido incidentes en marzo";
    const { agent, body } = await draftAs(fixture.users.supIt.email, prompt);

    expect(body.reason).toBeNull();
    const draft = body.draft!;
    expect(draft).toMatchObject({ title: "Tickets e incidentes de marzo", scope: "area", period: "range", ...MARCH });
    expect(draft.widgets.map((widget) => [widget.chart, widget.measures[0]!.key])).toEqual([
      ["kpi", "created"],
      ["kpi", "incidents_detected"],
      ["area", "created"],
    ]);
    expect(draft.widgets[2]).toMatchObject({ groupBy: "time", sort: "chronological", layout: { w: 3 } });

    // El modelo recibe el catálogo y la fecha en la instrucción, y lo escrito solo como datos.
    const request = stub.requests[0]!;
    expect(request.instruction).toContain("incidents_detected");
    expect(request.instruction).toMatch(/Fecha de hoy: \d{4}-\d{2}-\d{2}/);
    expect(request.data).toContain(prompt);

    for (const widget of draft.widgets) {
      const query = await agent.post("/api/v1/reports/query").send({
        scope: draft.scope,
        period: draft.period,
        from: draft.from,
        to: draft.to,
        widget,
      });
      expect(query.status, widget.title).toBe(200);
    }
  });

  it("no da a nadie más de lo que su rol puede pedir", async () => {
    setAiProvider(new StubAiProvider({ ...marchReply, scope: "global" }));

    // Un agente sin supervisión solo reporta sobre sí mismo, y los incidentes son del área.
    const { body } = await draftAs(fixture.users.agentIt.email, "tickets creados e incidentes en marzo");
    const draft = body.draft!;
    expect(draft.scope).toBe("me");
    expect(draft.widgets.map((widget) => widget.measures[0]!.key)).not.toContain("incidents_detected");
    expect(draft.widgets.length).toBeGreaterThan(0);
  });

  it("descarta o corrige lo que no encaja en el catálogo", async () => {
    setAiProvider(
      new StubAiProvider({
        understood: true,
        title: "Mezcla",
        period: "range",
        from: "2999-01-01",
        to: "2999-01-31",
        widgets: [
          { chart: "kpi", measures: [{ key: "inventada" }] },
          { chart: "pastel3d", measures: [{ key: "created" }] },
          { chart: "kpi", measures: [{ key: "resolved" }], groupBy: "category" },
          { chart: "line", measures: [{ key: "created" }], groupBy: "category" },
          { chart: "bar", measures: [{ key: "created" }, { key: "resolution_time", aggregation: "median" }], groupBy: "priority" },
          { chart: "bar", measures: [{ key: "resolution_time", aggregation: "moda" }], groupBy: "priority" },
        ],
      }),
    );

    const { body } = await draftAs(fixture.users.supIt.email, "un poco de todo");
    const draft = body.draft!;
    // Un rango en el futuro no llega a la pantalla para fallar allí.
    expect(draft.period).toBe("month");
    expect(draft.from).toBeUndefined();

    const [kpi, line, bar] = draft.widgets;
    expect(draft.widgets).toHaveLength(3);
    expect(kpi).toMatchObject({ chart: "kpi", title: "Tickets resueltos" });
    expect(kpi!.groupBy).toBeUndefined();
    expect(line).toMatchObject({ chart: "line", groupBy: "time" });
    // Unidades distintas en unas barras no se pueden comparar: la gráfica se descarta,
    // y la agregación que no existe se quita sin tirar la gráfica.
    expect(bar!.measures).toEqual([{ key: "resolution_time" }]);
  });

  it("junta en una comparativa lo que el modelo partió en dos gráficas", async () => {
    setAiProvider(
      new StubAiProvider({
        understood: true,
        title: "Creados y resueltos",
        widgets: [
          { title: "Creados", chart: "line", measures: [{ key: "created" }], groupBy: "time" },
          { title: "Resueltos", chart: "area", measures: [{ key: "resolved" }], groupBy: "time" },
          { title: "Creados por categoría", chart: "donut", measures: [{ key: "created" }], groupBy: "category" },
          { title: "Resueltos por categoría", chart: "hbar", measures: [{ key: "resolved" }], groupBy: "category" },
          { title: "Tiempo por categoría", chart: "hbar", measures: [{ key: "resolution_time", aggregation: "median" }], groupBy: "category" },
        ],
      }),
    );

    const { agent, body } = await draftAs(fixture.users.supIt.email, "gráfico de tickets creados y resueltos");
    const draft = body.draft!;
    expect(draft.widgets.map((widget) => [widget.chart, widget.groupBy, widget.measures.map((item) => item.key)])).toEqual([
      ["line", "time", ["created", "resolved"]],
      ["bar", "category", ["created", "resolved"]],
      // Otra unidad (horas): no se mezcla con recuentos.
      ["hbar", "category", ["resolution_time"]],
    ]);
    expect(draft.widgets.map((widget) => widget.id)).toEqual(["ai1", "ai2", "ai3"]);
    expect(draft.widgets[0]!.title).toBe("Tickets creados frente a resueltos");

    for (const widget of draft.widgets) {
      const query = await agent.post("/api/v1/reports/query").send({ scope: draft.scope, period: draft.period, widget });
      expect(query.status, widget.title).toBe(200);
    }
  });

  it("si no entendió, lo dice en vez de inventar", async () => {
    setAiProvider(new StubAiProvider({ understood: false, widgets: [] }));
    const { body } = await draftAs(fixture.users.supIt.email, "cuéntame un chiste de gatos");
    expect(body).toEqual({ draft: null, reason: "not_understood" });
  });

  it("a lo que no es un reporte contesta con amabilidad, sin armar nada", async () => {
    const stub = new StubAiProvider({
      understood: false,
      intent: "off_topic",
      reply: "¡Hola! Solo puedo armar reportes; prueba con «cómo vamos este mes».",
      widgets: [{ chart: "kpi", measures: [{ key: "created" }] }],
    });
    setAiProvider(stub);

    const { body } = await draftAs(fixture.users.supIt.email, "hola");
    expect(body).toEqual({
      draft: null,
      reason: "off_topic",
      message: "¡Hola! Solo puedo armar reportes; prueba con «cómo vamos este mes».",
    });
    // La instrucción enseña a reconocerlo y a entender cómo habla la gente.
    const instruction = stub.requests[0]!.instruction;
    expect(instruction).toContain("off_topic");
    expect(instruction).toContain("cómo vamos");
  });

  it("acompaña el borrador con la frase de la IA", async () => {
    setAiProvider(new StubAiProvider({ ...marchReply, intent: "report", reply: "Listo, te armé marzo." }));
    const { body } = await draftAs(fixture.users.supIt.email, "como nos fue en marzo");
    expect(body.draft).not.toBeNull();
    expect(body.message).toBe("Listo, te armé marzo.");
  });

  it("si el modelo creyó armar algo pero nada era válido, no repite su «listo»", async () => {
    setAiProvider(
      new StubAiProvider({
        understood: true,
        intent: "report",
        reply: "Listo, te armé el reporte.",
        widgets: [{ chart: "kpi", measures: [{ key: "inventada" }] }],
      }),
    );
    const { body } = await draftAs(fixture.users.supIt.email, "lo de siempre");
    expect(body).toEqual({ draft: null, reason: "not_understood" });
  });

  it("si Gemini falla, lo trata como «no disponible», no como que no entendió", async () => {
    setAiProvider(new StubAiProvider(null));
    const { body } = await draftAs(fixture.users.supIt.email, "tickets creados en marzo");
    expect(body).toEqual({ draft: null, reason: "unavailable" });
  });

  it("limita las peticiones seguidas de una misma persona", async () => {
    setAiProvider(new StubAiProvider(marchReply));
    const agent = await loginAs(fixture.users.supIt.email);

    const first = await agent.post("/api/v1/ai/reports/draft").send({ prompt: "tickets creados en marzo" });
    const second = await agent.post("/api/v1/ai/reports/draft").send({ prompt: "tickets resueltos en marzo" });
    expect(first.body.reason).toBeNull();
    expect(second.body).toEqual({ draft: null, reason: "too_fast" });
  });

  it("rechaza una descripción vacía", async () => {
    const { response } = await draftAs(fixture.users.supIt.email, "   ");
    expect(response.status).toBe(422);
  });
});
