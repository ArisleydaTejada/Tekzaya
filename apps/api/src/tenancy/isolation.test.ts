import bcrypt from "bcryptjs";
import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Area } from "../models/area.model";
import { nextNumber } from "../models/counter.model";
import { Asset, MaintenancePlan, SparePart, WorkOrder } from "../models/maintenance.models";
import { Message } from "../models/message.model";
import { Report } from "../models/report.model";
import { Attachment, Notification } from "../models/support.models";
import { Tenant } from "../models/tenant.model";
import { User } from "../models/user.model";
import {
  app,
  connect,
  createTenant,
  disconnect,
  loginAs,
  PASSWORD,
  resetDatabase,
  seedTicket,
  type Fixture,
} from "../test/fixtures";
import { runAsTenant } from "./context";
import { invalidateTenantCache } from "./resolveTenant";

/**
 * Definición de listo de F1 (plan SaaS §3.8): quien es de una empresa no llega a
 * nada de otra. La respuesta es 404 y no 403, para no confirmar siquiera que el
 * recurso existe.
 */

let fixture: Fixture;
const BETA_PASSWORD = "OtraClave1234!";

/** Lo que vive en la empresa Beta. */
const beta = {} as Record<
  "tenant" | "area" | "admin" | "ticket" | "asset" | "workOrder" | "plan" | "part" | "report" | "attachment",
  Types.ObjectId
>;

/** Una sesión en la empresa `slug`: cada petición lleva su `X-Tenant`. */
async function loginIn(slug: string, email: string, password: string) {
  const agent = request.agent(app).set("X-Tenant", slug);
  const response = await agent.post("/api/v1/auth/login").send({ email, password });
  if (response.status !== 200) throw new Error(`No se pudo entrar en ${slug}: ${response.status}`);
  return agent;
}

beforeAll(async () => {
  await connect();
  fixture = await resetDatabase();
  beta.tenant = await createTenant("beta", "Beta S.A.");

  await runAsTenant(beta.tenant, async () => {
    const area = await Area.create({ name: "IT y Sistemas", color: "#123456" });
    beta.area = area._id;
    // Mismo correo que la administradora de la otra empresa, otra contraseña.
    const admin = await User.create({
      name: "Bruno Beta",
      email: fixture.users.admin.email,
      passwordHash: await bcrypt.hash(BETA_PASSWORD, 4),
      areaId: area._id,
      role: "admin",
      status: "active",
    });
    beta.admin = admin._id;

    const ticket = await seedTicket({ areaId: area._id, requesterId: admin._id, title: "Secreto de Beta" });
    beta.ticket = ticket._id;
    await Message.create({ ticketId: ticket._id, authorId: admin._id, type: "public", body: "Solo Beta" });

    const asset = await Asset.create({
      number: await nextNumber("asset"),
      name: "Servidor de Beta",
      type: "printer",
      location: "Sótano",
      areaId: area._id,
    });
    beta.asset = asset._id;
    beta.workOrder = (
      await WorkOrder.create({
        number: await nextNumber("work_order"),
        type: "corrective",
        title: "Orden de Beta",
        assetId: asset._id,
        areaId: area._id,
      })
    )._id;
    beta.plan = (
      await MaintenancePlan.create({
        title: "Plan de Beta",
        areaId: area._id,
        assetId: asset._id,
        every: 1,
        unit: "month",
        mode: "fixed",
        startsOn: "2026-01-01",
        nextDueAt: "2026-12-01",
        leadDays: 3,
      })
    )._id;
    beta.part = (
      await SparePart.create({ number: await nextNumber("spare_part"), name: "Tóner de Beta", areaId: area._id })
    )._id;
    beta.report = (
      await Report.create({ ownerId: admin._id, title: "Reporte de Beta", scope: "global", period: "30d" })
    )._id;
    beta.attachment = (
      await Attachment.create({
        uploaderId: admin._id,
        ticketId: ticket._id,
        fileName: "contrato.pdf",
        mimeType: "application/pdf",
        sizeBytes: 10,
        storageKey: "no-existe",
      })
    )._id;
    await Notification.create({ userId: admin._id, type: "ticket_created", title: "Aviso de Beta" });
  });

  await seedTicket({ areaId: fixture.areas.it, requesterId: fixture.users.employeeIt.id, title: "Ticket de la casa" });
});
afterAll(disconnect);

describe("una sesión no cruza de empresa", () => {
  it("la cookie de una empresa no sirve en otra", async () => {
    const agent = await loginAs(fixture.users.admin.email);
    expect((await agent.get("/api/v1/me")).status).toBe(200);

    const elsewhere = await agent.get("/api/v1/me").set("X-Tenant", "beta");
    expect(elsewhere.status).toBe(401);
  });

  it("el mismo correo es otra cuenta en cada empresa, con su contraseña", async () => {
    const wrong = await request(app)
      .post("/api/v1/auth/login")
      .set("X-Tenant", "beta")
      .send({ email: fixture.users.admin.email, password: PASSWORD });
    expect(wrong.status).toBe(401);

    const agent = await loginIn("beta", fixture.users.admin.email, BETA_PASSWORD);
    const me = await agent.get("/api/v1/me");
    expect(me.body.name).toBe("Bruno Beta");
    expect(me.body.tenant).toMatchObject({ slug: "beta", name: "Beta S.A." });
  });

  it("quien entra en la dirección de otra empresa va a la suya con un pase de un solo uso", async () => {
    const email = "solo@beta.com";
    await runAsTenant(beta.tenant, async () =>
      User.create({
        name: "Sólo Beta",
        email,
        passwordHash: await bcrypt.hash(BETA_PASSWORD, 4),
        areaId: beta.area,
        role: "employee",
        status: "active",
      }),
    );

    // Con la contraseña equivocada no se revela en qué empresa está.
    const wrong = await request(app).post("/api/v1/auth/login").send({ email, password: "NoEsEsta123!" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.details).toBeUndefined();

    const redirect = await request(app).post("/api/v1/auth/login").send({ email, password: BETA_PASSWORD });
    expect(redirect.status).toBe(409);
    expect(redirect.body.error.code).toBe("other_workspace");
    const url = new URL(redirect.body.error.details.url as string);
    expect(url.hostname.startsWith("beta.")).toBe(true);
    const token = url.searchParams.get("token")!;

    // El pase es de Beta: en la empresa de origen no sirve.
    expect((await request(app).post("/api/v1/auth/handoff").send({ token })).status).toBe(400);

    const agent = request.agent(app).set("X-Tenant", "beta");
    const redeemed = await agent.post("/api/v1/auth/handoff").send({ token });
    expect(redeemed.status).toBe(200);
    expect(redeemed.body.tenant).toMatchObject({ slug: "beta" });
    expect((await agent.get("/api/v1/me")).body.email).toBe(email);

    // Y sirve una sola vez.
    const again = await request(app).post("/api/v1/auth/handoff").set("X-Tenant", "beta").send({ token });
    expect(again.status).toBe(400);
  });

  it("una empresa que no existe responde 404, una cancelada 403", async () => {
    const missing = await request(app).get("/api/v1/auth/session").set("X-Tenant", "nadie");
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("tenant_not_found");

    // Suspendida por impago sí entra: su administrador paga (F4, `billing/payments.test.ts`).
    await Tenant.updateOne({ _id: beta.tenant }, { $set: { status: "canceled" } });
    invalidateTenantCache();
    try {
      const canceled = await request(app).get("/api/v1/auth/session").set("X-Tenant", "beta");
      expect(canceled.status).toBe(403);
      expect(canceled.body.error.code).toBe("tenant_unavailable");
    } finally {
      await Tenant.updateOne({ _id: beta.tenant }, { $set: { status: "active" } });
      invalidateTenantCache();
    }
  });
});

describe("los recursos de otra empresa no existen", () => {
  const reads = (): string[] => [
    `/tickets/${beta.ticket}`,
    `/tickets/${beta.ticket}/messages`,
    `/tickets/${beta.ticket}/duplicate-candidates`,
    `/tickets/${beta.ticket}/merge-lookup`,
    `/ai/tickets/${beta.ticket}/summary`,
    `/assets/${beta.asset}`,
    `/assets/${beta.asset}/events`,
    `/ai/assets/${beta.asset}/replacement`,
    `/work-orders/${beta.workOrder}`,
    `/work-orders/${beta.workOrder}/assignee-options`,
    `/work-orders/${beta.workOrder}/part-options`,
    `/maintenance-plans/${beta.plan}`,
    `/spare-parts/${beta.part}`,
    `/spare-parts/${beta.part}/movements`,
    `/reports/${beta.report}`,
    `/attachments/${beta.attachment}`,
    `/areas/${beta.area}/members`,
    `/areas/${beta.area}/workload`,
  ];

  it("la propia empresa sí los ve (los ids son buenos)", async () => {
    const agent = await loginIn("beta", fixture.users.admin.email, BETA_PASSWORD);
    for (const path of [`/tickets/${beta.ticket}`, `/assets/${beta.asset}`, `/work-orders/${beta.workOrder}`]) {
      expect((await agent.get(`/api/v1${path}`)).status, path).toBe(200);
    }
  });

  it("al leerlos desde otra empresa: 404, incluso siendo administrador", async () => {
    const agent = await loginAs(fixture.users.admin.email);
    for (const path of reads()) {
      const response = await agent.get(`/api/v1${path}`);
      expect(response.status, path).toBe(404);
    }
  });

  it("al modificarlos desde otra empresa: 404, y no cambian", async () => {
    const agent = await loginAs(fixture.users.admin.email);
    const writes: [string, string, object][] = [
      ["patch", `/tickets/${beta.ticket}`, { priority: "urgent" }],
      ["post", `/tickets/${beta.ticket}/messages`, { type: "public", body: "Hola" }],
      ["post", `/tickets/${beta.ticket}/take`, {}],
      ["patch", `/assets/${beta.asset}`, { name: "Pisado" }],
      ["post", `/assets/${beta.asset}/retire`, { reason: "Pisado" }],
      ["patch", `/work-orders/${beta.workOrder}`, { title: "Pisado" }],
      ["patch", `/maintenance-plans/${beta.plan}`, { title: "Pisado" }],
      ["patch", `/spare-parts/${beta.part}`, { name: "Pisado" }],
      ["put", `/reports/${beta.report}`, { title: "Pisado" }],
      ["delete", `/reports/${beta.report}`, {}],
      ["patch", `/users/${beta.admin}`, { name: "Pisado" }],
      ["patch", `/admin/areas/${beta.area}`, { name: "Pisado" }],
    ];
    for (const [method, path, body] of writes) {
      const call = agent[method as "patch"](`/api/v1${path}`).send(body);
      const response = await call;
      // 422 si la validación del cuerpo va antes de buscar el recurso; nunca 2xx.
      expect([404, 422], `${method} ${path}: ${response.status}`).toContain(response.status);
    }

    await runAsTenant(beta.tenant, async () => {
      expect((await Asset.findById(beta.asset).lean())?.name).toBe("Servidor de Beta");
      expect((await User.findById(beta.admin).lean())?.name).toBe("Bruno Beta");
      expect(await Report.exists({ _id: beta.report })).not.toBeNull();
    });
  });

  it("no se puede enlazar lo propio con algo de otra empresa", async () => {
    const agent = await loginAs(fixture.users.admin.email);
    const order = await agent
      .post("/api/v1/work-orders")
      .send({ assetId: String(beta.asset), type: "corrective", title: "Con equipo ajeno", outOfService: false });
    expect([404, 422]).toContain(order.status);

    const own = await agent.get("/api/v1/tickets/by-number/1");
    expect(own.status).toBe(200);
    const link = await agent.patch(`/api/v1/tickets/${own.body.id}/asset`).send({ assetId: String(beta.asset) });
    expect([404, 422]).toContain(link.status);
  });

  it("las listas solo traen lo propio, y la numeración es de cada empresa", async () => {
    const agent = await loginAs(fixture.users.admin.email);

    const tickets = await agent.get("/api/v1/tickets");
    expect(tickets.body.items.map((t: { title: string }) => t.title)).toEqual(["Ticket de la casa"]);

    // Las dos empresas tienen su TK-0001; cada una ve el suyo.
    expect((await agent.get("/api/v1/tickets/by-number/1")).body.title).toBe("Ticket de la casa");

    const users = await agent.get("/api/v1/users");
    expect(JSON.stringify(users.body)).not.toContain("Bruno Beta");
    const assets = await agent.get("/api/v1/assets");
    expect(JSON.stringify(assets.body)).not.toContain("Servidor de Beta");
    const notifications = await agent.get("/api/v1/notifications");
    expect(JSON.stringify(notifications.body)).not.toContain("Aviso de Beta");
    const areas = await agent.get("/api/v1/areas");
    expect(areas.body.items.map((a: { id: string }) => a.id)).not.toContain(String(beta.area));
  });
});
