import { DAY_MS, type PlatformRole } from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Plan, Subscription, SUBSCRIPTION_EVENT_TYPES, SubscriptionEvent } from "../models/billing.models";
import { AuditEntry, PlatformAudit, PlatformUser, TenantUsageDaily } from "../models/platform.models";
import { Tenant } from "../models/tenant.model";
import { assignPlan } from "../modules/billing/subscription.service";
import { seedPlans } from "../seed/plans";
import { app, connect, createTenant, disconnect, loginAs, resetDatabase, type Fixture } from "../test/fixtures";
import { runAsPlatform, runAsTenant } from "../tenancy/context";
import { generateDemoHistory } from "./history";
import { runPlatformSnapshot } from "./snapshot";
import { generateTotpSecret, stepAt, totpCode } from "./totp";

/**
 * Consola de plataforma (plan SaaS F5, DoD §8.5): dos pasos obligatorios, un
 * token de empresa no sirve en /platform, indicadores contra una semilla con
 * eventos conocidos y suplantación auditada en los dos registros.
 */

let fixture: Fixture;
const PASSWORD = "OperadorSeguro2026!";

beforeAll(async () => {
  await connect();
  await seedPlans();
});
afterAll(disconnect);
beforeEach(async () => {
  fixture = await resetDatabase();
});

async function createOperator(role: PlatformRole = "owner", email = `${role}@tekzaya.com`) {
  const secret = generateTotpSecret();
  await runAsPlatform(() =>
    PlatformUser.create({
      email,
      name: `Operador ${role}`,
      role,
      passwordHash: bcrypt.hashSync(PASSWORD, 4),
      totpSecret: secret,
      totpEnabled: true,
    }),
  );
  return { email, secret };
}

/** Contraseña y código: la sesión completa de la consola. */
async function platformLogin(role: PlatformRole = "owner") {
  const { email, secret } = await createOperator(role);
  const agent = request.agent(app);
  const first = await agent.post("/platform/v1/auth/login").send({ email, password: PASSWORD }).expect(200);
  await agent
    .post("/platform/v1/auth/totp")
    .send({ challenge: first.body.challenge, code: totpCode(secret, stepAt(Date.now())) })
    .expect(200);
  return agent;
}

describe("acceso con dos pasos obligatorios (§8.1)", () => {
  it("la contraseña sola no abre la consola", async () => {
    const { email } = await createOperator();
    const agent = request.agent(app);
    const first = await agent.post("/platform/v1/auth/login").send({ email, password: PASSWORD }).expect(200);
    expect(first.body.challenge).toBeTruthy();
    expect(first.headers["set-cookie"]).toBeUndefined();
    expect((await agent.get("/platform/v1/overview")).status).toBe(401);

    // El desafío no sirve como sesión aunque se copie a la cookie.
    const forged = await request(app).get("/platform/v1/overview").set("Cookie", `tkp_session=${first.body.challenge}`);
    expect(forged.status).toBe(401);
  });

  it("un código incorrecto o ya usado se rechaza", async () => {
    const { email, secret } = await createOperator();
    const login = () => request(app).post("/platform/v1/auth/login").send({ email, password: PASSWORD });
    const challenge = (await login()).body.challenge as string;
    expect((await request(app).post("/platform/v1/auth/totp").send({ challenge, code: "000000" })).status).toBe(401);

    const code = totpCode(secret, stepAt(Date.now()));
    await request(app).post("/platform/v1/auth/totp").send({ challenge, code }).expect(200);
    const again = (await login()).body.challenge as string;
    expect((await request(app).post("/platform/v1/auth/totp").send({ challenge: again, code })).status).toBe(401);
  });

  it("el primer inicio de sesión obliga a configurar la aplicación de códigos", async () => {
    await runAsPlatform(() =>
      PlatformUser.create({ email: "nuevo@tekzaya.com", name: "Nuevo", role: "support", passwordHash: bcrypt.hashSync(PASSWORD, 4) }),
    );
    const agent = request.agent(app);
    const first = await agent.post("/platform/v1/auth/login").send({ email: "nuevo@tekzaya.com", password: PASSWORD }).expect(200);
    expect(first.body.enroll.uri).toMatch(/^otpauth:\/\/totp\//);
    const me = await agent
      .post("/platform/v1/auth/totp")
      .send({ challenge: first.body.challenge, code: totpCode(first.body.enroll.secret, stepAt(Date.now())) })
      .expect(200);
    expect(me.body).toMatchObject({ role: "support", totpEnabled: true });
    expect(await runAsPlatform(() => PlatformAudit.exists({ action: "operator.totp_enrolled" }))).toBeTruthy();
  });

  it("un token de empresa no sirve en /platform", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    const session = await admin.get("/api/v1/auth/session");
    expect(session.body.me).toBeTruthy();
    const login = await request(app).post("/api/v1/auth/login").send({ email: fixture.users.admin.email, password: "Prueba1234!" });
    const tenantToken = /tk_access=([^;]+)/.exec(String(login.headers["set-cookie"]))![1]!;

    expect((await admin.get("/platform/v1/overview")).status).toBe(401);
    const copied = await request(app).get("/platform/v1/overview").set("Cookie", `tkp_session=${tenantToken}`);
    expect(copied.status).toBe(401);
  });

  it("cada rol hace solo lo suyo (§8.1)", async () => {
    const support = await platformLogin("support");
    const plan = await support.post(`/platform/v1/tenants/${fixture.tenantId}/plan`).send({ planCode: "pro", interval: "month" });
    expect(plan.status).toBe(403);
    expect((await support.get("/platform/v1/operators")).status).toBe(403);

    const finance = await platformLogin("finance");
    const impersonate = await finance
      .post(`/platform/v1/tenants/${fixture.tenantId}/impersonate`)
      .send({ userId: String(fixture.users.admin.id), reason: "Revisar una factura" });
    expect(impersonate.status).toBe(403);
    expect((await finance.get("/platform/v1/overview")).status).toBe(200);
  });
});

describe("indicadores del resumen (§8.5)", () => {
  /**
   * Semilla conocida: A paga $450; B empieza en $200 y sube a $600; C paga $180;
   * D paga $300 y se va este mes. MRR esperado = 450 + 600 + 180 = $1.230.
   */
  async function seedKnownEvents(now: Date) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const before = (days: number) => new Date(monthStart.getTime() - days * DAY_MS);
    const thisMonth = new Date(Math.min(now.getTime() - 1000, monthStart.getTime() + DAY_MS));
    const ids = await Promise.all(["a", "b", "c", "d"].map((slug) => createTenant(`kpi-${slug}`)));
    const [a, b, c, d] = ids as [typeof ids[number], typeof ids[number], typeof ids[number], typeof ids[number]];
    const add = (tenantId: typeof a, type: (typeof SUBSCRIPTION_EVENT_TYPES)[number], at: Date, mrrBefore: number, mrrAfter: number, meta = {}) =>
      runAsTenant(tenantId, () => SubscriptionEvent.create({ type, at, mrrBefore, mrrAfter, meta }));
    await add(a, "created", before(60), 0, 45_000, { fromTrial: true });
    await add(b, "created", before(50), 0, 20_000);
    await add(b, "upgraded", before(10), 20_000, 60_000);
    await add(c, "created", before(40), 0, 18_000);
    await add(d, "created", before(70), 0, 30_000);
    await add(d, "canceled", thisMonth, 30_000, 0);
    await Tenant.updateMany({ _id: { $in: [a, b, c] } }, { $set: { status: "active" } });
    await Tenant.updateOne({ _id: d }, { $set: { status: "canceled" } });
  }

  it("MRR = $1.230, ARR, clientes de pago, ARPA y abandono", async () => {
    const now = new Date();
    await seedKnownEvents(now);
    const owner = await platformLogin();
    const { kpis, mrrByMonth } = (await owner.get("/platform/v1/overview").expect(200)).body;

    expect(kpis.mrr).toBe(123_000);
    expect(kpis.arr).toBe(123_000 * 12);
    expect(kpis.payingCustomers).toBe(3);
    expect(kpis.arpa).toBe(41_000);
    // Al empezar el mes pagaban A, B, C y D: se fue 1 de 4.
    expect(kpis.mrrPreviousMonth).toBe(153_000);
    expect(kpis.churn).toBeCloseTo(0.25);

    const current = mrrByMonth.at(-1);
    expect(current.mrr).toBe(123_000);
    expect(current.churn).toBe(-30_000);
    expect(current.cancellations).toBe(1);
    // La suma de los movimientos de los 12 meses explica el MRR de hoy.
    const moves = mrrByMonth.reduce(
      (total: number, row: { new: number; expansion: number; contraction: number; churn: number }) =>
        total + row.new + row.expansion + row.contraction + row.churn,
      0,
    );
    expect(moves).toBe(123_000);
  });

  it("la tabla de clientes lleva MRR y salud, y se exporta en CSV", async () => {
    await assignPlan(fixture.tenantId, "pro");
    await runPlatformSnapshot({ days: 3 });
    const owner = await platformLogin();
    const rows = (await owner.get("/platform/v1/tenants").expect(200)).body;
    const own = rows.find((row: { id: string }) => row.id === String(fixture.tenantId));
    // Técnicos con la regla del límite del plan: sin administradores ni supervisores.
    expect(own).toMatchObject({ planCode: "pro", status: "active", agents: 4 });
    expect(own.mrr).toBeGreaterThan(0);
    expect(["green", "amber", "red"]).toContain(own.health);

    // El detalle coincide con la lista y trae los supervisores de cada área frente al tope del plan.
    const detail = (await owner.get(`/platform/v1/tenants/${fixture.tenantId}`).expect(200)).body;
    expect(detail.usage.find((row: { key: string }) => row.key === "agents").used).toBe(own.agents);
    expect(detail.supervisors.limit).toBe(1);
    expect(detail.supervisors.areas.length).toBeGreaterThan(0);
    expect(detail.supervisors.areas.some((area: { used: number }) => area.used >= 1)).toBe(true);

    const csv = await owner.get("/platform/v1/tenants.csv").expect(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain("Empresa,Subdominio,Plan");
  });

  it("las instantáneas diarias y el historial de demostración alimentan las gráficas", async () => {
    await runPlatformSnapshot({ days: 7 });
    expect(await runAsPlatform(() => TenantUsageDaily.countDocuments({ tenantId: fixture.tenantId }))).toBe(7);

    const result = await generateDemoHistory();
    expect(result.tenants).toBeGreaterThan(10);
    // Repetirlo no duplica.
    await generateDemoHistory();
    expect(await Tenant.countDocuments({ slug: /^hist-/ })).toBe(result.tenants);

    const owner = await platformLogin();
    const overview = (await owner.get("/platform/v1/overview").expect(200)).body;
    expect(overview.mrrByMonth).toHaveLength(12);
    expect(overview.kpis.mrr).toBeGreaterThan(0);
    expect(overview.volume.length).toBeGreaterThan(0);
    expect(overview.failedPayments.length + overview.mrrByMonth.filter((row: { new: number }) => row.new > 0).length).toBeGreaterThan(0);
    const system = (await owner.get("/platform/v1/system").expect(200)).body;
    expect(system.jobs.find((job: { name: string }) => job.name === "instantaneas-de-uso").ok).toBe(true);
  });
});

describe("suplantación auditada (§8.4)", () => {
  it("queda en la auditoría de la plataforma y en la de la empresa, y es de solo lectura", async () => {
    const owner = await platformLogin();
    const grant = await owner
      .post(`/platform/v1/tenants/${fixture.tenantId}/impersonate`)
      .send({ userId: String(fixture.users.employeeVentas.id), reason: "El cliente no ve su ticket" })
      .expect(201);
    const token = new URL(grant.body.url).searchParams.get("token")!;
    expect(await runAsPlatform(() => PlatformAudit.exists({ action: "tenant.impersonated", tenantId: fixture.tenantId }))).toBeTruthy();

    const viewer = request.agent(app);
    const session = await viewer.post("/api/v1/auth/impersonate").send({ token }).expect(200);
    expect(session.body.impersonation).toMatchObject({ operatorName: "Operador owner", readOnly: true });
    expect(await AuditEntry.exists({ action: "impersonation.started" })).toBeTruthy();

    // Ve como esa persona, pero no cambia nada.
    const me = await viewer.get("/api/v1/me").expect(200);
    expect(me.body.email).toBe(fixture.users.employeeVentas.email);
    expect(me.body.impersonation.readOnly).toBe(true);
    const write = await viewer.post("/api/v1/tickets").send({ title: "x", description: "y", areaId: String(fixture.areas.it) });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe("impersonation_read_only");

    // El enlace es de un solo uso.
    expect((await request(app).post("/api/v1/auth/impersonate").send({ token })).status).toBe(400);
  });

  it("con escritura solo el dueño, y el enlace no sirve en otra empresa", async () => {
    const support = await platformLogin("support");
    const denied = await support
      .post(`/platform/v1/tenants/${fixture.tenantId}/impersonate`)
      .send({ userId: String(fixture.users.admin.id), reason: "Ajustar configuración", write: true });
    expect(denied.status).toBe(403);

    const grant = await support
      .post(`/platform/v1/tenants/${fixture.tenantId}/impersonate`)
      .send({ userId: String(fixture.users.admin.id), reason: "Ajustar configuración" })
      .expect(201);
    const token = new URL(grant.body.url).searchParams.get("token")!;
    await createTenant("otra");
    const elsewhere = await request(app).post("/api/v1/auth/impersonate").set("X-Tenant", "otra").send({ token });
    expect(elsewhere.status).toBe(400);
  });
});

describe("planes y clientes desde la consola", () => {
  it("un precio nuevo no toca a los clientes actuales hasta aplicarlo", async () => {
    await assignPlan(fixture.tenantId, "pro");
    const before = (await runAsTenant(fixture.tenantId, () => Subscription.findOne({}).lean()))!.unitAmount;
    const owner = await platformLogin();
    const plan = (await owner.get("/platform/v1/plans").expect(200)).body.find((item: { code: string }) => item.code === "pro");
    const { customers: _customers, code: _code, ...editable } = plan;
    await owner
      .put("/platform/v1/plans/pro")
      .send({ ...editable, prices: [{ interval: "month", amount: 9_900, currency: "USD" }, { interval: "year", amount: 99_000, currency: "USD" }] })
      .expect(200);
    expect((await runAsTenant(fixture.tenantId, () => Subscription.findOne({}).lean()))!.unitAmount).toBe(before);

    await owner.post("/platform/v1/plans/pro/apply-price").expect(200);
    expect((await runAsTenant(fixture.tenantId, () => Subscription.findOne({}).lean()))!.unitAmount).toBe(9_900);
    await seedPlans({ overwrite: true });
    expect((await Plan.findOne({ code: "pro" }).lean())!.prices[0]!.amount).not.toBe(9_900);
  });

  it("suspender, reactivar, extender la prueba y anotar quedan auditados", async () => {
    await assignPlan(fixture.tenantId, "pro", { status: "trialing" });
    const owner = await platformLogin();
    const base = `/platform/v1/tenants/${fixture.tenantId}`;
    await owner.post(`${base}/extend-trial`).send({ days: 7 }).expect(200);
    await owner.post(`${base}/suspend`).expect(200);
    expect((await Tenant.findById(fixture.tenantId).lean())!.status).toBe("suspended");
    await owner.post(`${base}/reactivate`).expect(200);
    expect((await Tenant.findById(fixture.tenantId).lean())!.status).toBe("trialing");
    await owner.post(`${base}/notes`).send({ body: "Llamar el lunes" }).expect(201);

    const detail = (await owner.get(base).expect(200)).body;
    expect(detail.notes[0].body).toBe("Llamar el lunes");
    expect(detail.subscription.status).toBe("trialing");
    const actions = (await owner.get("/platform/v1/audit").expect(200)).body.map((entry: { action: string }) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["tenant.trial_extended", "tenant.suspended", "tenant.reactivated", "tenant.note_added"]));
  });
});
