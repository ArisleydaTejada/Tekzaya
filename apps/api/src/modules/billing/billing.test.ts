import {
  DEFAULT_SETTINGS,
  FEATURE_NOT_IN_PLAN,
  LIMIT_REACHED,
  PLAN_CATALOG,
  priceFor,
  type LimitsOverride,
  type PlanCode,
} from "@tekzaya/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Area } from "../../models/area.model";
import { Subscription, SubscriptionEvent } from "../../models/billing.models";
import { Notification } from "../../models/support.models";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { seedPlans } from "../../seed/plans";
import { app, connect, disconnect, loginAs, resetDatabase, type Fixture } from "../../test/fixtures";
import { setAiProvider, aiProvider, type AiProvider } from "../ai/ai.provider";
import { assignPlan } from "./subscription.service";
import { consumeAiAction } from "./usage";

/**
 * Plan SaaS F2 (§4.5): límites por plan → 402 `limit_reached`, funciones fuera
 * del plan → 403 `feature_not_in_plan`. La empresa de las pruebas nace sin plan
 * (sin límites); cada prueba le asigna el que necesita.
 */

let fixture: Fixture;

beforeAll(async () => {
  await connect();
  await seedPlans();
});
afterAll(async () => {
  setAiProvider(null);
  await disconnect();
});
beforeEach(async () => {
  fixture = await resetDatabase();
});

async function onPlan(code: PlanCode, override?: LimitsOverride): Promise<void> {
  await assignPlan(fixture.tenantId, code);
  if (override) await Tenant.updateOne({ _id: fixture.tenantId }, { $set: { limitsOverride: override } });
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2048, 1)]);

const invite = (agent: request.Agent, n: number, role?: "requester") =>
  agent.post("/api/v1/users").send({
    name: `Persona ${String.fromCharCode(64 + n)}`,
    email: `persona${n}@tekzaya.test`,
    areaId: String(fixture.areas.it),
    ...(role ? { role } : {}),
  });

describe("sin plan asignado", () => {
  it("no hay límites ni candados: la empresa de antes de F2 sigue igual", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    const me = await admin.get("/api/v1/me").expect(200);
    expect(me.body.entitlements.planCode).toBeNull();
    expect(me.body.entitlements.features.spareParts).toBe(true);
    expect((await admin.get("/api/v1/spare-parts")).status).toBe(200);
  });
});

describe("técnicos", () => {
  beforeEach(async () => {
    await onPlan("basic");
    // El fixture trae 4 técnicos (ni la administradora ni las 2 supervisoras cuentan);
    // se dejan 3 para quedar bajo el tope de 5.
    await User.updateMany({ _id: fixture.users.employeeVentas.id }, { $set: { status: "disabled" } });
  });

  it("el técnico n.º 6 en Básico → 402 limit_reached; los solicitantes no cuentan", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    for (const n of [4, 5]) expect((await invite(admin, n)).status).toBe(201);

    const sixth = await invite(admin, 6);
    expect(sixth.status).toBe(402);
    expect(sixth.body.error.code).toBe(LIMIT_REACHED);
    expect(sixth.body.error.message).toContain("5 técnicos");

    // Solicitantes ilimitados.
    for (const n of [7, 8, 9]) expect((await invite(admin, n, "requester")).status).toBe(201);
  });

  it("reactivar a alguien o sacarlo de solicitante también ocupa un lugar", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    for (const n of [4, 5]) expect((await invite(admin, n)).status).toBe(201);

    const reactivate = await admin.patch(`/api/v1/users/${fixture.users.employeeVentas.id}`).send({ status: "active" });
    expect(reactivate.status).toBe(402);

    // Quitarle la supervisión a alguien lo vuelve técnico.
    const demote = await admin.patch(`/api/v1/users/${fixture.users.supIt.id}`).send({ isAreaSupervisor: false });
    expect(demote.status).toBe(402);

    const requester = await invite(admin, 10, "requester");
    const promote = await admin.patch(`/api/v1/users/${requester.body.user.id}`).send({ role: "employee" });
    expect(promote.status).toBe(402);

    // Desactivar a uno libera su lugar.
    await admin.patch(`/api/v1/users/${fixture.users.agentIt.id}`).send({ status: "disabled" }).expect(200);
    await admin.patch(`/api/v1/users/${fixture.users.employeeVentas.id}`).send({ status: "active" }).expect(200);
  });

  it("los supervisores no cuentan como técnicos, pero cada área admite uno en Básico", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    for (const n of [4, 5]) expect((await invite(admin, n)).status).toBe(201);
    // Con los 5 técnicos ocupados, un supervisor todavía entra… en un área sin supervisor.
    const area = await Area.create({ name: "Mantenimiento", color: "#123456" });
    const supervisor = await admin
      .post("/api/v1/users")
      .send({ name: "Saúl Supervisor", email: "saul@example.com", areaId: String(area._id), role: "employee", isAreaSupervisor: true });
    expect(supervisor.status).toBe(201);

    // IT ya tiene a su supervisora: un segundo no cabe en Básico.
    const second = await admin.patch(`/api/v1/users/${fixture.users.agentIt.id}`).send({ isAreaSupervisor: true });
    expect(second.status).toBe(402);
    expect(second.body.error.message).toContain("un supervisor por área");
    const replace = await admin.put(`/api/v1/admin/areas/${String(fixture.areas.it)}/supervisors`).send({
      userIds: [String(fixture.users.supIt.id), String(fixture.users.agentIt.id)],
    });
    expect(replace.status).toBe(402);

    // En Empresa caben 3.
    await onPlan("enterprise");
    await admin.patch(`/api/v1/users/${fixture.users.agentIt.id}`).send({ isAreaSupervisor: true }).expect(200);
  });
});

describe("funciones fuera del plan", () => {
  it("GET /spare-parts en Básico → 403 feature_not_in_plan; en Profesional, 200", async () => {
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    const locked = await admin.get("/api/v1/spare-parts");
    expect(locked.status).toBe(403);
    expect(locked.body.error.code).toBe(FEATURE_NOT_IN_PLAN);

    await onPlan("pro");
    expect((await admin.get("/api/v1/spare-parts")).status).toBe(200);
  });

  it("el candado de repuestos no frena el resto de las rutas", async () => {
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    expect((await admin.get("/api/v1/assets")).status).toBe(200);
    expect((await admin.get("/api/v1/work-orders")).status).toBe(200);
  });

  it("reportes propios: en Básico no se guardan; las plantillas siguen", async () => {
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    const created = await admin.post("/api/v1/reports").send({});
    expect(created.status).toBe(403);
    expect(created.body.error.code).toBe(FEATURE_NOT_IN_PLAN);
    expect((await admin.get("/api/v1/reports/catalog")).status).toBe(200);
  });

  it("SLA en Básico: guardar lo mismo o cambiar la zona horaria sí; cambiar plazos, horario o festivos, no", async () => {
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    const settings = (await admin.get("/api/v1/settings").expect(200)).body;

    await admin
      .patch("/api/v1/settings")
      .send({ slaPolicies: settings.slaPolicies, businessHours: settings.businessHours, holidays: settings.holidays })
      .expect(200);
    await admin
      .patch("/api/v1/settings")
      .send({ businessHours: { ...settings.businessHours, timezone: "America/Bogota" } })
      .expect(200);

    const policy = { ...DEFAULT_SETTINGS.slaPolicies, low: { ...DEFAULT_SETTINGS.slaPolicies.low, resolutionMinutes: 9999 } };
    const sla = await admin.patch("/api/v1/settings").send({ slaPolicies: policy });
    expect(sla.status).toBe(403);
    expect(sla.body.error.code).toBe(FEATURE_NOT_IN_PLAN);
    expect((await admin.patch("/api/v1/settings").send({ holidays: ["2026-12-25"] })).status).toBe(403);

    await onPlan("pro");
    await admin.patch("/api/v1/settings").send({ holidays: ["2026-12-25"] }).expect(200);
  });
});

describe("otros límites", () => {
  it("áreas: Básico permite 2; una excepción a mano sube el tope", async () => {
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    const area = (n: number) => admin.post("/api/v1/admin/areas").send({ name: `Área ${n}`, color: "#7c8cae", categories: [] });
    expect((await area(3)).status).toBe(402);

    await Tenant.updateOne({ _id: fixture.tenantId }, { $set: { limitsOverride: { maxAreas: 3 } } });
    expect((await area(3)).status).toBe(201);
    expect((await area(4)).status).toBe(402);
  });

  it("almacenamiento: un adjunto que no cabe → 402", async () => {
    // ~1 KB de espacio: el PNG de 2 KB no entra.
    await onPlan("basic", { storageGb: 1e-6 });
    const admin = await loginAs(fixture.users.admin.email);
    const upload = await admin
      .post("/api/v1/attachments")
      .attach("file", PNG, { filename: "captura.png", contentType: "image/png" });
    expect(upload.status).toBe(402);
    expect(upload.body.error.code).toBe(LIMIT_REACHED);
  });
});

describe("cupo de IA", () => {
  const stub: AiProvider = {
    configured: true,
    json: async () => null,
    text: async () => "respuesta",
  };

  it("cada llamada gasta una acción; sin cupo responde null y /ai/status la apaga", async () => {
    setAiProvider(stub);
    await onPlan("pro", { aiActionsPerMonth: 2 });
    const admin = await loginAs(fixture.users.admin.email);

    const ask = () => aiProvider().text({ instruction: "x", data: "y" });
    expect(await ask()).toBe("respuesta");
    expect(await ask()).toBe("respuesta");
    expect(await ask()).toBeNull();

    const status = (await admin.get("/api/v1/ai/status").expect(200)).body;
    expect(status.configured).toBe(false);
    expect(status.quota).toEqual({ used: 2, limit: 2 });
    expect(status.unavailableReason).toBe("quota_exhausted");
  });

  it("Básico no incluye IA, y /ai/status lo dice en vez de culpar a la clave", async () => {
    setAiProvider(stub);
    await onPlan("basic");
    expect(await consumeAiAction()).toBe(false);
    const admin = await loginAs(fixture.users.admin.email);
    expect((await admin.get("/api/v1/ai/status").expect(200)).body).toMatchObject({
      configured: false,
      unavailableReason: "not_in_plan",
    });

    // Aunque el servidor tampoco tenga clave, para la empresa el motivo es el plan.
    setAiProvider({ ...stub, configured: false });
    expect((await admin.get("/api/v1/ai/status").expect(200)).body.unavailableReason).toBe("not_in_plan");
  });

  it("con IA en el plan y sin clave en el servidor, el motivo es la clave", async () => {
    setAiProvider({ ...stub, configured: false });
    await onPlan("pro");
    const admin = await loginAs(fixture.users.admin.email);
    expect((await admin.get("/api/v1/ai/status").expect(200)).body.unavailableReason).toBe("no_key");
  });
});

describe("administradores", () => {
  const inviteAdmin = (agent: request.Agent, n: number) =>
    agent.post("/api/v1/users").send({ name: `Admin ${String.fromCharCode(64 + n)}`, email: `admin${n}@tekzaya.test`, areaId: String(fixture.areas.it), role: "admin" });

  it("no cuentan como técnicos y tienen su propio tope: 1 en Básico, 2 en Profesional, 4 en Empresa", async () => {
    expect(PLAN_CATALOG.map((plan) => plan.limits.maxAdmins)).toEqual([1, 2, 4]);
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    const body = (await admin.get("/api/v1/billing").expect(200)).body;
    expect(body.usage.find((row: { key: string }) => row.key === "agents").used).toBe(4);

    const second = await inviteAdmin(admin, 2);
    expect(second.status).toBe(402);
    expect(second.body.error.message).toContain("1 administrador");
    // Ascender a alguien también ocupa el lugar.
    expect((await admin.patch(`/api/v1/users/${fixture.users.agentIt.id}`).send({ role: "admin" })).status).toBe(402);

    await onPlan("pro");
    expect((await inviteAdmin(admin, 2)).status).toBe(201);
    expect((await inviteAdmin(admin, 3)).status).toBe(402);
  });
});

describe("avisos al 80 % y al 100 %", () => {
  it("avisa a los administradores una sola vez por umbral", async () => {
    // 4 técnicos de 6 (67 %): el 5.º cruza el 80 % y el 6.º llega al 100 %.
    await onPlan("pro", { maxAgents: 6 });
    const admin = await loginAs(fixture.users.admin.email);

    await invite(admin, 1).expect(201);
    await invite(admin, 2).expect(201);
    await admin.patch(`/api/v1/users/${fixture.users.agentIt.id}`).send({ status: "disabled" }).expect(200);
    await invite(admin, 3).expect(201);

    const alerts = await Notification.find({ type: "plan_limit", userId: fixture.users.admin.id }).sort({ createdAt: 1 }).lean();
    expect(alerts.map((a) => a.title)).toEqual(["Usas el 80 % de técnicos", "Llegaste al límite de técnicos"]);
  });
});

describe("Plan y facturación", () => {
  it("GET /billing devuelve plan, uso frente a límites y catálogo; solo para el administrador", async () => {
    await onPlan("basic");
    const admin = await loginAs(fixture.users.admin.email);
    const body = (await admin.get("/api/v1/billing").expect(200)).body;

    expect(body.entitlements.planCode).toBe("basic");
    expect(body.subscription).toMatchObject({ planCode: "basic", status: "active" });
    expect(body.plans.map((p: { code: string }) => p.code)).toEqual(["basic", "pro", "enterprise"]);
    expect(body.usage.find((row: { key: string }) => row.key === "agents")).toMatchObject({ used: 4, limit: 5 });
    expect(body.usage.find((row: { key: string }) => row.key === "admins")).toMatchObject({ used: 1, limit: 1 });
    expect(body.billingMode).toBe("simulated");

    const supervisor = await loginAs(fixture.users.supIt.email);
    expect((await supervisor.get("/api/v1/billing")).status).toBe(403);
  });

  it("GET /me lleva el plan para que la web pinte los candados", async () => {
    await onPlan("basic");
    const employee = await loginAs(fixture.users.agentIt.email);
    const me = (await employee.get("/api/v1/me").expect(200)).body;
    expect(me.entitlements).toMatchObject({ planCode: "basic", features: { spareParts: false } });
  });

  it("asignar un plan deja una sola suscripción y registra el evento", async () => {
    await onPlan("basic");
    await onPlan("pro");
    expect(await Subscription.countDocuments()).toBe(1);
    const events = await SubscriptionEvent.find().sort({ at: 1 }).lean();
    expect(events.map((e) => e.type)).toEqual(["created", "upgraded"]);
    // Precio fijo por plan: el del Profesional, tenga los técnicos que tenga.
    expect(events[1]!.mrrAfter).toBe(priceFor(PLAN_CATALOG.find((plan) => plan.code === "pro")!, "month"));
  });
});

it("una empresa no ve el plan de otra", async () => {
  await onPlan("basic");
  const res = await request(app).get("/api/v1/billing").set("X-Tenant", "otra-que-no-existe");
  expect(res.status).toBe(404);
});
