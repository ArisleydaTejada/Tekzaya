import {
  BILLING_READ_ONLY,
  BILLING_SUSPENDED,
  DAY_MS,
  PAYMENT_DECLINED,
  priceFor,
  PLAN_CATALOG,
} from "@tekzaya/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sentMail } from "../../mail/mailer";
import { Invoice, Subscription, SubscriptionEvent } from "../../models/billing.models";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { seedPlans } from "../../seed/plans";
import { app, connect, disconnect, loginAs, resetDatabase, type Fixture } from "../../test/fixtures";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";
import { runBillingJob } from "../../jobs/billing.job";
import { setBillingGateway, SimulatedGateway, type ChargeRequest } from "./gateway";
import { runBillingCycle } from "./payments.service";
import { assignPlan } from "./subscription.service";

/**
 * Plan SaaS F4 (§7.8): la pasarela simulada decide según la tarjeta de prueba,
 * un número que no es de prueba no llega a la pasarela, y el ciclo prueba →
 * pago → renovación fallida → solo lectura → suspendida → pago → activa.
 */

let fixture: Fixture;
let charges: ChargeRequest[];

beforeAll(async () => {
  await connect();
  await seedPlans();
});
afterAll(async () => {
  setBillingGateway(null);
  await disconnect();
});
beforeEach(async () => {
  fixture = await resetDatabase();
  // La simulada de siempre, pero anotando lo que le llega.
  charges = [];
  const simulated = new SimulatedGateway();
  setBillingGateway({
    createCheckout: () => simulated.createCheckout(),
    charge: (input) => {
      charges.push(input);
      return simulated.charge(input);
    },
    changePlan: () => simulated.changePlan(),
    cancel: () => simulated.cancel(),
    refund: () => simulated.refund(),
  });
  await assignPlan(fixture.tenantId, "pro", { status: "trialing" });
});

const CARDS = {
  ok: "4242 4242 4242 4242",
  declined: "4000 0000 0000 0002",
  funds: "4000 0000 0000 9995",
  renewalFails: "4000 0000 0000 0341",
  mastercard: "5555 5555 5555 4444",
};

const card = (number: string) => ({ number, expMonth: 12, expYear: new Date().getUTCFullYear() + 2, cvc: "123", name: "Arisleyda Tejada" });

const planOf = (code: string) => PLAN_CATALOG.find((plan) => plan.code === code)!;
const PRO = planOf("pro");
// Los precios salen del catálogo: cambiarlos no rompe las pruebas.
const PRO_MONTH = priceFor(PRO, "month");
const PRO_YEAR = priceFor(PRO, "year");
const ENTERPRISE_MONTH = priceFor(planOf("enterprise"), "month");
const BASIC_MONTH = priceFor(planOf("basic"), "month");

async function admin() {
  return loginAs(fixture.users.admin.email);
}

async function buy(agent: request.Agent, number: string, body: Record<string, unknown> = {}) {
  return agent.post("/api/v1/billing/checkout").send({ planCode: "pro", interval: "month", card: card(number), ...body });
}

async function tenant() {
  invalidateTenantCache();
  return (await Tenant.findById(fixture.tenantId).lean())!;
}

/** El fixture tiene 5 técnicos (las supervisoras no cuentan): con uno más, el Básico se queda corto. */
/** El fixture trae 4 técnicos (la administradora no cuenta): con estos dos son 6, uno más de lo que admite el Básico. */
const sixthAgent = () =>
  User.create([
    { name: "Quinto Técnico", email: "quinto@example.com", areaId: fixture.areas.it, role: "employee", status: "active" },
    { name: "Sexto Técnico", email: "sexto@example.com", areaId: fixture.areas.it, role: "employee", status: "active" },
  ]);

const newTicket = (agent: request.Agent) =>
  agent.post("/api/v1/tickets").send({
    title: "La impresora no imprime",
    description: "Desde esta mañana no sale nada por la impresora del piso 2.",
    areaId: String(fixture.areas.it),
  });

describe("tarjetas de prueba (§7.3)", () => {
  it("4242: aprueba, deja la empresa activa y emite FAC-0001", async () => {
    const agent = await admin();
    const paid = await buy(agent, CARDS.ok);
    expect(paid.status).toBe(201);
    expect(paid.body.invoice).toMatchObject({ number: "FAC-0001", status: "paid", total: priceFor(PRO, "month") });
    expect(paid.body.invoice.card).toEqual({ brand: "visa", last4: "4242" });

    expect((await tenant()).status).toBe("active");
    const sub = await Subscription.findOne({}).lean();
    expect(sub).toMatchObject({ status: "active", paymentMethod: { last4: "4242", testCard: "success" } });
    // Nunca se guarda el número completo ni el CVC.
    expect(JSON.stringify(sub)).not.toContain("4242424242424242");
    expect(JSON.stringify(sub)).not.toContain('"123"');

    const created = await SubscriptionEvent.findOne({ type: "created" }).lean();
    expect(created).toMatchObject({ mrrBefore: 0, mrrAfter: PRO_MONTH, meta: { fromTrial: true } });
  });

  it.each([
    ["rechazada", CARDS.declined, "Tarjeta rechazada"],
    ["fondos insuficientes", CARDS.funds, "Fondos insuficientes"],
  ])("%s: 402 con el motivo y no cambia nada", async (_name, number, reason) => {
    const agent = await admin();
    const declined = await buy(agent, number);
    expect(declined.status).toBe(402);
    expect(declined.body.error).toMatchObject({ code: PAYMENT_DECLINED, message: reason });

    expect((await tenant()).status).toBe("trialing");
    expect(await Subscription.findOne({}).lean()).toMatchObject({ status: "trialing" });
    expect(await Invoice.countDocuments({})).toBe(0);
  });

  it("0341: el primer pago se aprueba y la renovación falla", async () => {
    const agent = await admin();
    expect((await buy(agent, CARDS.renewalFails)).status).toBe(201);

    const renewal = await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    expect(renewal.body.result).toContain("pago fallido");
    const failed = await Invoice.findOne({ kind: "renewal" }).lean();
    expect(failed).toMatchObject({ status: "failed", failureReason: "Tarjeta rechazada en la renovación" });
    expect(await tenant()).toMatchObject({ status: "past_due" });
    expect(sentMail().some((mail) => mail.subject === "No pudimos cobrar tu suscripción a Tekzaya")).toBe(true);
  });

  it("5555: Mastercard aprobada, y se renueva", async () => {
    const agent = await admin();
    const paid = await buy(agent, CARDS.mastercard);
    expect(paid.status).toBe(201);
    expect(paid.body.invoice.card).toEqual({ brand: "mastercard", last4: "4444" });

    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    const renewed = await Invoice.findOne({ kind: "renewal" }).lean();
    expect(renewed).toMatchObject({ status: "paid", number: 2 });
    expect(await SubscriptionEvent.countDocuments({ type: "renewed" })).toBe(1);
  });

  it("otra tarjeta válida se aprueba; un número inválido no llega a la pasarela", async () => {
    const agent = await admin();
    const invalid = await buy(agent, "4111 1111 1111 1112");
    expect(invalid.status).toBe(422);
    expect(JSON.stringify(invalid.body)).toContain("no es válido");
    expect(charges).toHaveLength(0);
    expect((await tenant()).status).toBe("trialing");

    const amex = await buy(agent, "3782 822463 10005", { card: { ...card("378282246310005"), cvc: "1234" } });
    expect(amex.status).toBe(201);
    expect(charges[0]!.card).toEqual({ brand: "amex", last4: "0005", behavior: "success" });
    expect((await tenant()).status).toBe("active");
  });

  it("la pasarela recibe solo marca, últimos 4 y comportamiento", async () => {
    await buy(await admin(), CARDS.ok);
    expect(charges).toHaveLength(1);
    expect(charges[0]!.card).toEqual({ brand: "visa", last4: "4242", behavior: "success" });
    expect(JSON.stringify(charges[0])).not.toContain("4242424242424242");
  });
});

describe("precio fijo por plan y cambios con prorrateo (§7.4, paso 4)", () => {
  it("el precio no depende de cuántos técnicos tenga la empresa", async () => {
    const agent = await admin();
    const quote = await agent.post("/api/v1/billing/quote").send({ planCode: "pro", interval: "month" }).expect(200);
    expect(quote.body.total).toBe(PRO_MONTH);
    // Un técnico más no cambia nada.
    await agent.post("/api/v1/users").send({ name: "Otro", email: "otro@tekzaya.test", areaId: String(fixture.areas.it) }).expect(201);
    expect((await agent.post("/api/v1/billing/quote").send({ planCode: "pro", interval: "month" }).expect(200)).body.total).toBe(PRO_MONTH);
    expect(quote.body.lines[0].description).not.toContain("técnico");
  });

  it("subir de plan a mitad de período cobra solo la diferencia de los días que faltan", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 10 }).expect(200);

    const sub = (await Subscription.findOne({}).lean())!;
    const now = Date.now() + 10 * DAY_MS;
    const ratio = (sub.currentPeriodEnd!.getTime() - now) / (sub.currentPeriodEnd!.getTime() - sub.currentPeriodStart!.getTime());

    const quote = await agent.post("/api/v1/billing/quote").send({ planCode: "enterprise", interval: "month" }).expect(200);
    expect(quote.body.kind).toBe("change");
    expect(Math.abs(quote.body.total - (Math.round(ENTERPRISE_MONTH * ratio) - Math.round(PRO_MONTH * ratio)))).toBeLessThanOrEqual(2);
    // Se conserva el período.
    expect(quote.body.periodEnd).toBe(sub.currentPeriodEnd!.toISOString());

    const paid = await agent.post("/api/v1/billing/checkout").send({ planCode: "enterprise", interval: "month" }).expect(201);
    expect(paid.body.invoice.total).toBe(quote.body.total);
    expect(await SubscriptionEvent.findOne({ type: "upgraded" }).lean()).toMatchObject({ mrrBefore: PRO_MONTH, mrrAfter: ENTERPRISE_MONTH });
  });

  it("pasar a anual abre un período nuevo con crédito por los días no usados", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    const quote = await agent.post("/api/v1/billing/quote").send({ planCode: "pro", interval: "year" }).expect(200);
    expect(quote.body.total).toBeGreaterThanOrEqual(PRO_YEAR - PRO_MONTH - 2);
    expect(quote.body.total).toBeLessThanOrEqual(PRO_YEAR - PRO_MONTH + 2);
    await agent.post("/api/v1/billing/checkout").send({ planCode: "pro", interval: "year" }).expect(201);
    expect(await SubscriptionEvent.findOne({ type: "interval_changed" }).lean()).toBeTruthy();
  });

  it("bajar de plan deja saldo a favor y 14 días con los límites anteriores", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);

    await sixthAgent();
    // 6 técnicos: en Básico (máximo 5) sobran.
    const quote = await agent.post("/api/v1/billing/quote").send({ planCode: "basic", interval: "month" }).expect(200);
    expect(quote.body.total).toBe(0);
    expect(quote.body.creditAfter).toBeGreaterThan(0);
    expect(quote.body.downgradeGraceDays).toBe(14);

    await agent.post("/api/v1/billing/checkout").send({ planCode: "basic", interval: "month" }).expect(201);
    const me = await agent.get("/api/v1/me").expect(200);
    expect(me.body.entitlements.planCode).toBe("basic");
    // Durante el plazo rige el tope de técnicos del Profesional…
    expect(me.body.entitlements.limits.maxAgents).toBe(50);
    expect(me.body.entitlements.features.spareParts).toBe(false);
    expect(await SubscriptionEvent.findOne({ type: "downgraded" }).lean()).toBeTruthy();

    // …y al terminar, el del Básico.
    await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 15 }).expect(200);
    const after = await agent.get("/api/v1/me").expect(200);
    expect(after.body.entitlements.limits.maxAgents).toBe(5);
  });

  it("si al terminar el plazo sigue por encima del plan, queda en solo lectura hasta ajustarse", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await sixthAgent();
    // 6 técnicos; el Básico permite 5.
    await agent.post("/api/v1/billing/checkout").send({ planCode: "basic", interval: "month" }).expect(201);
    const during = await agent.get("/api/v1/me").expect(200);
    expect(during.body.billing.downgradeGraceUntil).toBeTruthy();

    // A 3 días del final, el aviso.
    const reminder = await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 12 }).expect(200);
    expect(reminder.body.result).toContain("aviso: termina el plazo");
    expect(sentMail().some((mail) => mail.subject.startsWith("Ajústate a tu plan"))).toBe(true);

    const end = await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 3 }).expect(200);
    expect(end.body.result).toContain("solo lectura (agents)");
    expect((await tenant()).overLimitSince).toBeTruthy();
    const me = await agent.get("/api/v1/me").expect(200);
    expect(me.body.billing.overLimitSince).toBeTruthy();
    expect(me.body.billing.downgradeGraceUntil).toBeNull();

    // Nadie crea ni cambia nada; ver sigue abierto.
    const employee = await loginAs(fixture.users.employeeIt.email);
    const blocked = await newTicket(employee);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("plan_over_limit");
    expect((await newTicket(agent)).status).toBe(403);
    expect((await employee.get("/api/v1/tickets")).status).toBe(200);
    // Lo que reduce el uso solo lo hace el administrador.
    expect((await employee.patch(`/api/v1/users/${String(fixture.users.supRrhh.id)}`).send({ status: "disabled" })).status).toBe(403);

    // El administrador desactiva a una persona y la cuenta vuelve sola.
    await agent.patch(`/api/v1/users/${String(fixture.users.supRrhh.id)}`).send({ status: "disabled" }).expect(200);
    const back = await agent.get("/api/v1/me").expect(200);
    expect(back.body.billing.overLimitSince).toBeNull();
    expect((await tenant()).overLimitSince).toBeUndefined();
    expect((await newTicket(employee)).status).toBe(201);
  });

  it("una empresa que ya está por encima de su plan sin haber bajado recibe el mismo plazo", async () => {
    // Como la Beta del seed: asignada directamente al Básico con más técnicos de los que admite.
    await sixthAgent();
    await assignPlan(fixture.tenantId, "basic");
    invalidateTenantCache();
    const agent = await admin();

    const start = await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 1 }).expect(200);
    expect(start.body.result).toContain("por encima del plan: plazo hasta");
    expect((await agent.get("/api/v1/me").expect(200)).body.billing.downgradeGraceUntil).toBeTruthy();
    // Durante el plazo se sigue trabajando.
    expect((await newTicket(agent)).status).toBe(201);

    const end = await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 14 }).expect(200);
    expect(end.body.result).toContain("solo lectura (agents)");
    expect((await newTicket(agent)).status).toBe(403);
  });

  it("mejorar el plan también levanta el bloqueo", async () => {
    await sixthAgent();
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.post("/api/v1/billing/checkout").send({ planCode: "basic", interval: "month" }).expect(201);
    await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 15 }).expect(200);
    expect((await newTicket(agent)).status).toBe(403);

    await agent.post("/api/v1/billing/checkout").send({ planCode: "pro", interval: "month" }).expect(201);
    expect((await newTicket(agent)).status).toBe(201);
    expect((await tenant()).overLimitSince).toBeUndefined();

    // Ya desbloqueada, bajar otra vez vuelve a dar el plazo.
    const quote = await agent.post("/api/v1/billing/quote").send({ planCode: "basic", interval: "month" }).expect(200);
    expect(quote.body.downgradeGraceDays).toBe(14);
  });

  it("el saldo a favor se descuenta en la renovación", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.post("/api/v1/billing/checkout").send({ planCode: "basic", interval: "month" }).expect(201);
    const credit = (await Subscription.findOne({}).lean())!.creditCents!;
    expect(credit).toBeGreaterThan(0);

    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    const renewal = (await Invoice.findOne({ kind: "renewal" }).lean())!;
    expect(renewal.total).toBe(Math.max(0, BASIC_MONTH - credit));
    expect(renewal.lines.some((line) => line.description === "Saldo a favor aplicado")).toBe(true);
  });

  it("no se compra el mismo plan otra vez", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    expect((await agent.post("/api/v1/billing/quote").send({ planCode: "pro", interval: "month" })).status).toBe(409);
  });
});

describe("impago y período de gracia (§7.6)", () => {
  it("prueba → pago → renovación fallida → gracia → solo lectura → suspendida → pago → activa", async () => {
    const agent = await admin();
    const employee = await loginAs(fixture.users.employeeVentas.email);
    await buy(agent, CARDS.renewalFails);
    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);

    // Días 1 a 7: todo funciona; el administrador ve el aviso.
    let me = await agent.get("/api/v1/me").expect(200);
    expect(me.body.billing).toMatchObject({ tenantStatus: "past_due", phase: "grace" });
    expect((await newTicket(employee)).status).toBe(201);

    // Días 8 a 14: ver y exportar sí; crear, no.
    await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 7 }).expect(200);
    me = await agent.get("/api/v1/me").expect(200);
    expect(me.body.billing.phase).toBe("read_only");
    const blocked = await newTicket(employee);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe(BILLING_READ_ONLY);
    expect((await employee.get("/api/v1/tickets")).status).toBe(200);
    expect(sentMail().some((mail) => mail.subject === "Tu cuenta de Tekzaya está en solo lectura")).toBe(true);

    // Día 15: suspendida. Solo el administrador entra, y solo a pagar.
    await agent.post("/api/v1/billing/demo/advance-clock").send({ days: 7 }).expect(200);
    expect((await tenant()).status).toBe("suspended");
    const shut = await employee.get("/api/v1/tickets");
    expect(shut.status).toBe(403);
    expect(shut.body.error.code).toBe(BILLING_SUSPENDED);
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: fixture.users.employeeVentas.email, password: "Prueba1234!" });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe(BILLING_SUSPENDED);
    expect((await agent.get("/api/v1/tickets")).status).toBe(403);
    const account = await agent.get("/api/v1/billing/account").expect(200);
    const pending = account.body.invoices.find((invoice: { status: string }) => invoice.status === "failed");
    expect(pending).toBeTruthy();

    // Pagar con otra tarjeta: activa al momento.
    const declined = await agent.post(`/api/v1/billing/invoices/${pending.number}/pay`).send({ card: card(CARDS.declined) });
    expect(declined.status).toBe(402);
    await agent.post(`/api/v1/billing/invoices/${pending.number}/pay`).send({ card: card(CARDS.ok) }).expect(200);
    expect((await tenant()).status).toBe("active");
    expect((await newTicket(employee)).status).toBe(201);
    expect(await SubscriptionEvent.findOne({ type: "reactivated" }).lean()).toBeTruthy();
  });

  it("con un pago pendiente no se puede cambiar de plan", async () => {
    const agent = await admin();
    await buy(agent, CARDS.renewalFails);
    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    const change = await agent.post("/api/v1/billing/checkout").send({ planCode: "enterprise", interval: "month" });
    expect(change.status).toBe(409);
  });

  it("marcar una factura como pagada (control de demostración) reactiva la empresa", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.post("/api/v1/billing/demo/fail-next-renewal").expect(200);
    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    expect((await tenant()).status).toBe("past_due");

    await agent.post("/api/v1/billing/demo/invoices/FAC-0002/mark-paid").expect(200);
    expect((await tenant()).status).toBe("active");
    expect(await Invoice.findOne({ number: 2 }).lean()).toMatchObject({ status: "paid", markedPaidManually: true });
  });

  it("la prueba que termina sin pago entra en el mismo período de gracia", async () => {
    const agent = await admin();
    await agent.post("/api/v1/billing/demo/end-trial").expect(200);
    expect(await tenant()).toMatchObject({ status: "past_due" });
    expect(await SubscriptionEvent.findOne({ type: "trial_ended" }).lean()).toBeTruthy();
    expect(sentMail().some((mail) => mail.subject === "Terminó tu prueba de Tekzaya")).toBe(true);

    // Elegir plan la reactiva.
    await buy(agent, CARDS.ok);
    expect((await tenant()).status).toBe("active");
  });
});

describe("cancelar (§7.4, paso 6)", () => {
  it("sigue activa hasta el final del período, luego pasa a canceled y se borra a los 90 días", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.post("/api/v1/billing/cancel").expect(200);
    expect((await tenant()).status).toBe("active");
    await agent.post("/api/v1/billing/resume").expect(200);
    await agent.post("/api/v1/billing/cancel").expect(200);

    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    expect(await tenant()).toMatchObject({ status: "canceled" });
    expect(await Invoice.countDocuments({ kind: "renewal" })).toBe(0);
    // Cancelada, la empresa ya no entra.
    expect((await agent.get("/api/v1/me")).status).toBe(403);

    await Tenant.updateOne({ _id: fixture.tenantId }, { $inc: { billingClockOffsetDays: 61 } });
    expect(await runBillingCycle()).toContain("aviso de borrado (60 días)");
    await Tenant.updateOne({ _id: fixture.tenantId }, { $inc: { billingClockOffsetDays: 25 } });
    expect(await runBillingCycle()).toContain("aviso de borrado (85 días)");
    expect((await tenant()).deletedAt).toBeFalsy();
    await Tenant.updateOne({ _id: fixture.tenantId }, { $inc: { billingClockOffsetDays: 5 } });
    expect(await runBillingCycle()).toContain("dada de baja");
    expect((await tenant()).deletedAt).toBeTruthy();
  });
});

describe("el trabajo diario y las facturas", () => {
  it("es idempotente: la segunda pasada no cobra dos veces", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await Tenant.updateOne({ _id: fixture.tenantId }, { $inc: { billingClockOffsetDays: 65 } });
    invalidateTenantCache();

    const first = await runBillingJob();
    expect(Object.values(first)[0]).toContain("renovada");
    // 65 días: dos renovaciones mensuales.
    expect(await Invoice.countDocuments({ kind: "renewal", status: "paid" })).toBe(2);
    const second = await runBillingJob();
    expect(Object.values(second)[0]).toBe("sin cambios");
    expect(await Invoice.countDocuments({ kind: "renewal" })).toBe(2);
  });

  it("el PDF de una empresa con plan pagado sale sin la leyenda de demostración", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    const pdf = await agent
      .get("/api/v1/billing/invoices/FAC-0001/pdf")
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    const text = (pdf.body as Buffer).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).not.toContain("Documento de demostración sin validez fiscal");
    expect(text).toContain("FAC-0001");
  });

  it("una empresa con el plan asignado a mano (semilla, migración) renueva con la 4242", async () => {
    await assignPlan(fixture.tenantId, "pro");
    expect((await Subscription.findOne({}).lean())!.paymentMethod).toMatchObject({ last4: "4242", testCard: "success" });
    await (await admin()).post("/api/v1/billing/demo/next-renewal").expect(200);
    expect(await Invoice.findOne({ kind: "renewal" }).lean()).toMatchObject({ status: "paid" });
    expect((await tenant()).status).toBe("active");
  });

  it("la facturación es solo del administrador", async () => {
    const employee = await loginAs(fixture.users.employeeVentas.email);
    expect((await employee.get("/api/v1/billing/account")).status).toBe(403);
    expect((await buy(employee, CARDS.ok)).status).toBe(403);
  });
});

describe("renovar por adelantado y pago automático", () => {
  /** Adelanta el reloj hasta `daysBefore` días antes del vencimiento actual. */
  async function goToDaysBeforeEnd(agent: request.Agent, daysBefore: number) {
    const end = (await Subscription.findOne({}).lean())!.currentPeriodEnd!;
    // El reloj de facturación, que las pruebas anteriores pudieron adelantar.
    const now = new Date((await agent.get("/api/v1/billing/account").expect(200)).body.state.now);
    const days = Math.floor((end.getTime() - now.getTime()) / DAY_MS) - daysBefore;
    await agent.post("/api/v1/billing/demo/advance-clock").send({ days }).expect(200);
  }

  it("se puede renovar desde 5 días antes, y el período nuevo empieza donde termina el actual", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    const before = (await Subscription.findOne({}).lean())!.currentPeriodEnd!;

    // Antes de los 5 días: todavía no.
    let account = await agent.get("/api/v1/billing/account").expect(200);
    expect(account.body.subscription.renewal).toMatchObject({ available: false, total: PRO_MONTH });
    expect((await agent.post("/api/v1/billing/renew").send({})).status).toBe(409);

    await goToDaysBeforeEnd(agent, 3);
    account = await agent.get("/api/v1/billing/account").expect(200);
    expect(account.body.subscription.renewal.available).toBe(true);

    const renewed = await agent.post("/api/v1/billing/renew").send({}).expect(201);
    expect(renewed.body.invoice).toMatchObject({ status: "paid", total: PRO_MONTH, periodStart: before.toISOString() });
    const sub = (await Subscription.findOne({}).lean())!;
    expect(sub.currentPeriodStart!.toISOString()).toBe(before.toISOString());
    expect(sub.currentPeriodEnd!.getTime()).toBeGreaterThan(before.getTime());
    expect(await SubscriptionEvent.findOne({ type: "renewed", "meta.early": true }).lean()).toBeTruthy();

    // El job ya no cobra en la fecha vieja.
    await goToDaysBeforeEnd(agent, 20);
    expect(await Invoice.countDocuments({ kind: "renewal" })).toBe(1);
  });

  it("renovar por adelantado paga también la renovación que iba a fallar", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.post("/api/v1/billing/demo/fail-next-renewal").expect(200);
    await goToDaysBeforeEnd(agent, 1);
    await agent.post("/api/v1/billing/renew").send({ card: card(CARDS.mastercard) }).expect(201);
    expect((await Subscription.findOne({}).lean())!).toMatchObject({ forceRenewalFailure: false, paymentMethod: { last4: "4444" } });
  });

  it("una tarjeta rechazada no cambia nada", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    const before = (await Subscription.findOne({}).lean())!.currentPeriodEnd!;
    await goToDaysBeforeEnd(agent, 2);
    const declined = await agent.post("/api/v1/billing/renew").send({ card: card(CARDS.declined) });
    expect(declined.status).toBe(402);
    expect(declined.body.error.code).toBe(PAYMENT_DECLINED);
    expect((await Subscription.findOne({}).lean())!.currentPeriodEnd!.toISOString()).toBe(before.toISOString());
  });

  it("sin pago automático: aviso 5 días antes, factura pendiente al vencer y pagarla la reactiva", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    const off = await agent.put("/api/v1/billing/auto-renew").send({ autoRenew: false }).expect(200);
    expect(off.body.subscription.autoRenew).toBe(false);

    await goToDaysBeforeEnd(agent, 4);
    expect(sentMail().some((mail) => mail.subject === "Tu suscripción a Tekzaya vence pronto")).toBe(true);

    const chargesBefore = charges.length;
    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    // No se intentó cobrar: la factura queda pendiente y la empresa, en el período de gracia.
    expect(charges.length).toBe(chargesBefore);
    const open = (await Invoice.findOne({ kind: "renewal" }).lean())!;
    expect(open).toMatchObject({ status: "open", total: PRO_MONTH });
    expect(await tenant()).toMatchObject({ status: "past_due" });
    expect(sentMail().some((mail) => mail.subject === "Tu suscripción a Tekzaya venció")).toBe(true);
    expect((await agent.post("/api/v1/billing/checkout").send({ planCode: "enterprise", interval: "month" })).status).toBe(409);

    await agent.post(`/api/v1/billing/invoices/FAC-${String(open.number).padStart(4, "0")}/pay`).send({}).expect(200);
    expect((await tenant()).status).toBe("active");
    expect((await Invoice.findById(open._id).lean())!.status).toBe("paid");
  });

  it("con el pago automático activado de nuevo, la renovación se cobra sola", async () => {
    const agent = await admin();
    await buy(agent, CARDS.ok);
    await agent.put("/api/v1/billing/auto-renew").send({ autoRenew: false }).expect(200);
    await agent.put("/api/v1/billing/auto-renew").send({ autoRenew: true }).expect(200);
    await agent.post("/api/v1/billing/demo/next-renewal").expect(200);
    expect(await Invoice.findOne({ kind: "renewal" }).lean()).toMatchObject({ status: "paid" });
  });

  it("en la prueba gratis no hay pago automático que elegir", async () => {
    const agent = await admin();
    expect((await agent.put("/api/v1/billing/auto-renew").send({ autoRenew: false })).status).toBe(409);
  });
});
