import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sentMail } from "../../mail/mailer";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { seedPlans } from "../../seed/plans";
import { app, connect, disconnect, loginAs, PASSWORD, resetDatabase, type Fixture } from "../../test/fixtures";
import { setGoogleVerifier } from "../auth/google";
import { assignPlan } from "../billing/subscription.service";

/**
 * Plan SaaS F3 §5.1–§5.3: cómo se entra a cada empresa.
 */

let fixture: Fixture;

beforeAll(async () => {
  await connect();
  await seedPlans();
});
afterAll(disconnect);
beforeEach(async () => {
  fixture = await resetDatabase();
});
afterEach(() => setGoogleVerifier(null));

/** Google "devuelve" este correo, sin salir a la red. */
function googleSays(email: string, name = "Persona Google") {
  setGoogleVerifier(async () => ({ email, name, sub: `google-${email}` }));
}

const google = () => request(app).post("/api/v1/auth/google").send({ credential: "credencial-de-prueba" });

describe("dominios permitidos (DoD §5.5)", () => {
  beforeEach(async () => {
    await assignPlan(fixture.tenantId, "pro");
    const admin = await loginAs(fixture.users.admin.email);
    await admin.patch("/api/v1/admin/access").send({ allowedDomains: ["tekzaya.test"] }).expect(200);
  });

  it("con allowedDomains: [\"tekzaya.test\"], Google con @gmail.com → rechazado", async () => {
    googleSays("alguien@gmail.com");
    const res = await google();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("google_domain_not_allowed");
  });

  it("con el dominio permitido entra quien tiene cuenta; sin cuenta y sin alta automática, no", async () => {
    googleSays(fixture.users.agentIt.email);
    expect((await google()).status).toBe(200);

    googleSays("nueva@tekzaya.test");
    expect((await google()).body.error.code).toBe("unknown_google_account");
  });

  it("alta automática: quien entra con el dominio permitido se crea como solicitante", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    await admin.patch("/api/v1/admin/access").send({ autoProvision: true }).expect(200);

    googleSays("nueva@tekzaya.test", "Nora Nueva");
    const res = await google();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: "nueva@tekzaya.test", name: "Nora Nueva", role: "requester" });
  });
});

describe("métodos de acceso", () => {
  it("con la contraseña apagada, el login la rechaza y la pantalla solo ofrece Google", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    await admin.patch("/api/v1/admin/access").send({ password: false, google: true }).expect(200);

    const login = await request(app).post("/api/v1/auth/login").send({ email: fixture.users.agentIt.email, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe("method_disabled");

    googleSays("x@y.com");
    const config = (await request(app).get("/api/v1/auth/tenant").expect(200)).body;
    expect(config.methods).toEqual({ password: false, google: true });
  });

  it("no se pueden apagar los dos", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    expect((await admin.patch("/api/v1/admin/access").send({ password: false, google: false })).status).toBe(422);
  });

  it("solo el administrador entra a Acceso", async () => {
    const supervisor = await loginAs(fixture.users.supIt.email);
    expect((await supervisor.get("/api/v1/admin/access")).status).toBe(403);
  });
});

describe("funciones del plan", () => {
  it("en Básico no hay dominios, política ni marca; la pantalla de login no muestra marca", async () => {
    await assignPlan(fixture.tenantId, "basic");
    const admin = await loginAs(fixture.users.admin.email);
    expect((await admin.patch("/api/v1/admin/access").send({ allowedDomains: ["a.com"] })).body.error.code).toBe("feature_not_in_plan");
    expect((await admin.patch("/api/v1/admin/access").send({ branding: { primaryColor: "#112233", loginMessage: null } })).status).toBe(403);
    // Lo que sí: métodos de acceso.
    await admin.patch("/api/v1/admin/access").send({ google: false }).expect(200);

    // Aunque quedara guardada de un plan anterior, la marca no se muestra.
    await Tenant.updateOne({ _id: fixture.tenantId }, { $set: { "branding.primaryColor": "#112233" } });
    expect((await request(app).get("/api/v1/auth/tenant")).body.branding).toBeNull();
  });

  it("en Profesional, la marca llega a la pantalla de login", async () => {
    await assignPlan(fixture.tenantId, "pro");
    const admin = await loginAs(fixture.users.admin.email);
    await admin
      .patch("/api/v1/admin/access")
      .send({ branding: { primaryColor: "#112233", loginMessage: "Usa tu correo @tekzaya.test" } })
      .expect(200);
    const config = (await request(app).get("/api/v1/auth/tenant")).body;
    expect(config).toMatchObject({
      name: "Empresa de pruebas",
      branding: { primaryColor: "#112233", loginMessage: "Usa tu correo @tekzaya.test", logoUrl: null },
    });
  });

  it("el alta automática necesita dominios", async () => {
    await assignPlan(fixture.tenantId, "pro");
    const admin = await loginAs(fixture.users.admin.email);
    expect((await admin.patch("/api/v1/admin/access").send({ autoProvision: true })).status).toBe(422);
  });
});

describe("contraseñas y sesión (§5.3)", () => {
  it("cambiar la contraseña cierra las sesiones de otros equipos y deja abierta la actual", async () => {
    const laptop = await loginAs(fixture.users.agentIt.email);
    const phone = await loginAs(fixture.users.agentIt.email);

    await laptop
      .post("/api/v1/me/password")
      .send({ currentPassword: PASSWORD, password: "OtraClave2026x" })
      .expect(204);

    expect((await laptop.get("/api/v1/me")).status).toBe(200);
    expect((await phone.get("/api/v1/me")).status).toBe(401);
    expect((await phone.get("/api/v1/auth/session")).body.me).toBeNull();
  });

  it("la política de la empresa sube el largo mínimo", async () => {
    await assignPlan(fixture.tenantId, "pro");
    const admin = await loginAs(fixture.users.admin.email);
    await admin.patch("/api/v1/admin/access").send({ passwordPolicy: { minLength: 16, maxAgeDays: null } }).expect(200);

    const agent = await loginAs(fixture.users.agentIt.email);
    const short = await agent.post("/api/v1/me/password").send({ currentPassword: PASSWORD, password: "Corta12345678" });
    expect(short.status).toBe(422);
    expect(short.body.error.message).toContain("16");
  });

  it("una contraseña vencida se marca en /me", async () => {
    await assignPlan(fixture.tenantId, "pro");
    await Tenant.updateOne({ _id: fixture.tenantId }, { $set: { "auth.passwordMaxAgeDays": 30 } });
    await User.updateOne({ _id: fixture.users.agentIt.id }, { $set: { passwordChangedAt: new Date(Date.now() - 40 * 86_400_000) } });
    const agent = await loginAs(fixture.users.agentIt.email);
    expect((await agent.get("/api/v1/me")).body.passwordExpired).toBe(true);
  });
});

describe("correo transaccional (§6)", () => {
  it("¿olvidaste tu contraseña? manda el enlace; con un correo desconocido responde igual y no manda nada", async () => {
    const known = await request(app).post("/api/v1/auth/forgot-password").send({ email: fixture.users.agentIt.email });
    const unknown = await request(app).post("/api/v1/auth/forgot-password").send({ email: "nadie@tekzaya.test" });
    expect(known.status).toBe(202);
    expect(unknown.body).toEqual(known.body);

    expect(sentMail()).toHaveLength(1);
    const mail = sentMail()[0]!;
    expect(mail.to).toBe(fixture.users.agentIt.email);
    expect(mail.text).toMatch(/http:\/\/prueba\.localhost:\d+\/restablecer\?token=/);
  });

  it("invitar a alguien le manda el enlace con el nombre de la empresa", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    await admin
      .post("/api/v1/users")
      .send({ name: "Nora Nueva", email: "nora@tekzaya.test", areaId: String(fixture.areas.it) })
      .expect(201);
    const mail = sentMail().find((item) => item.to === "nora@tekzaya.test")!;
    expect(mail.subject).toBe("Te invitaron a Empresa de pruebas en Tekzaya");
    expect(mail.text).toContain("/invitacion?token=");
  });
});

describe("asistente de bienvenida", () => {
  it("siembra datos de ejemplo y los borra sin tocar lo demás", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    const own = await admin.post("/api/v1/tickets").send({ title: "Ticket real de la empresa", description: "Algo que de verdad pasó.", areaId: String(fixture.areas.it) });
    expect(own.status).toBe(201);

    const seeded = await admin.post("/api/v1/onboarding/sample").expect(201);
    expect(seeded.body.hasSampleData).toBe(true);
    const withSample = (await admin.get("/api/v1/tickets").query({ scope: "all" })).body.total as number;
    expect((await admin.get("/api/v1/assets")).body.items).toHaveLength(3);

    const cleared = await admin.delete("/api/v1/onboarding/sample").expect(200);
    expect(cleared.body.hasSampleData).toBe(false);
    expect((await admin.get("/api/v1/assets")).body.items).toHaveLength(0);
    const after = (await admin.get("/api/v1/tickets").query({ scope: "all" })).body.total as number;
    expect(withSample - after).toBe(4);
    await admin.get(`/api/v1/tickets/${own.body.id}`).expect(200);

    await admin.post("/api/v1/onboarding/complete").expect(200);
    expect((await admin.get("/api/v1/onboarding")).body.completed).toBe(true);
  });
});
