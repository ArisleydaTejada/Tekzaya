import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sentMail } from "../../mail/mailer";
import { Subscription } from "../../models/billing.models";
import { Tenant } from "../../models/tenant.model";
import { User } from "../../models/user.model";
import { seedPlans } from "../../seed/plans";
import { app, connect, disconnect, resetDatabase } from "../../test/fixtures";
import { runAsTenant } from "../../tenancy/context";

/**
 * Plan SaaS F3 §5.4: registro → verificación del correo → la empresa nace en
 * prueba del plan Profesional con su administrador dentro.
 */

beforeAll(async () => {
  await connect();
  await seedPlans();
});
afterAll(disconnect);
beforeEach(async () => {
  await resetDatabase();
});

const SIGNUP = {
  companyName: "Acme S.R.L.",
  slug: "acme",
  name: "Ana Acme",
  email: "Ana@Acme.com",
  password: "Acme12345678",
};

/** El enlace del último correo a `to`. */
function linkIn(to: string): URL {
  const mail = [...sentMail()].reverse().find((item) => item.to === to);
  if (!mail) throw new Error(`No hay correo para ${to}`);
  const url = /https?:\/\/\S+/.exec(mail.text)?.[0];
  if (!url) throw new Error("El correo no trae enlace");
  return new URL(url);
}

function signUp(body = SIGNUP) {
  return request(app).post("/api/v1/public/signup").send(body);
}

describe("subdominio", () => {
  it("reservados, ofensivos, mal formados y ocupados no están disponibles", async () => {
    const check = async (slug: string) =>
      (await request(app).get("/api/v1/public/slug-check").query({ slug })).body as { available: boolean; reason: string };

    for (const slug of ["www", "app", "api", "console", "admin", "status", "docs", "mail", "help"]) {
      expect((await check(slug)).available, slug).toBe(false);
    }
    expect((await check("mierdas-sa")).available).toBe(false);
    expect((await check("-acme")).available).toBe(false);
    expect((await check("ab")).reason).toContain("3 caracteres");
    // La empresa de las pruebas ya existe.
    expect((await check("prueba")).available).toBe(false);
    expect(await check("acme")).toEqual({ slug: "acme", available: true, reason: null });

    // Un registro sin verificar lo reserva.
    await signUp().expect(202);
    expect((await check("acme")).available).toBe(false);
    expect((await signUp({ ...SIGNUP, email: "otro@acme.com" })).status).toBe(409);
  });
});

describe("registro y verificación", () => {
  it("el correo trae el enlace al subdominio; verificar crea la empresa en prueba y deja la sesión abierta", async () => {
    await signUp().expect(202);
    const link = linkIn("ana@acme.com");
    expect(link.hostname).toBe("acme.localhost");
    expect(link.pathname).toBe("/verificar");
    // La empresa no existe hasta verificar.
    expect(await Tenant.exists({ slug: "acme" })).toBeNull();

    const agent = request.agent(app).set("X-Tenant", "acme");
    const verified = await agent.post("/api/v1/public/verify-signup").send({ token: link.searchParams.get("token") });
    expect(verified.status).toBe(200);
    expect(verified.body.slug).toBe("acme");

    const tenant = await Tenant.findOne({ slug: "acme" }).lean();
    expect(tenant).toMatchObject({ name: "Acme S.R.L.", status: "trialing" });
    expect(tenant!.trialEndsAt!.getTime() - Date.now()).toBeGreaterThan(13 * 86_400_000);

    // La sesión es de Acme y ya funciona.
    const me = (await agent.get("/api/v1/me").expect(200)).body;
    expect(me).toMatchObject({ email: "ana@acme.com", role: "admin", onboardingPending: true });
    expect(me.entitlements.planCode).toBe("pro");
    await runAsTenant(tenant!._id, async () => {
      expect(await Subscription.findOne({}).lean()).toMatchObject({ status: "trialing" });
    });

    // El enlace sirve una sola vez.
    const again = await request(app).post("/api/v1/public/verify-signup").send({ token: link.searchParams.get("token") });
    expect(again.status).toBe(400);
  });

  it("la sesión de Acme no sirve en otra empresa", async () => {
    await signUp().expect(202);
    const agent = request.agent(app).set("X-Tenant", "acme");
    await agent.post("/api/v1/public/verify-signup").send({ token: linkIn("ana@acme.com").searchParams.get("token") }).expect(200);

    await signUp({ ...SIGNUP, companyName: "Beta", slug: "beta", email: "bruno@beta.com" }).expect(202);
    await request(app).post("/api/v1/public/verify-signup").send({ token: linkIn("bruno@beta.com").searchParams.get("token") }).expect(200);

    const cross = await agent.get("/api/v1/me").set("X-Tenant", "beta");
    expect(cross.status).toBe(401);
  });

  it("valida el formulario", async () => {
    const weak = await signUp({ ...SIGNUP, password: "corta" });
    expect(weak.status).toBe(422);
    const reserved = await signUp({ ...SIGNUP, slug: "admin" });
    expect(reserved.status).toBe(422);
  });
});

describe("buscar mis espacios desde app.", () => {
  it("manda por correo los enlaces; la respuesta es la misma exista o no la cuenta", async () => {
    const known = await request(app).post("/api/v1/public/lookup").send({ email: "admin@tekzaya.test" });
    const unknown = await request(app).post("/api/v1/public/lookup").send({ email: "nadie@tekzaya.test" });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);

    // El envío va en segundo plano.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(linkIn("admin@tekzaya.test").hostname).toBe("prueba.localhost");
    expect(sentMail().some((mail) => mail.to === "nadie@tekzaya.test")).toBe(false);
  });

  it("no ofrece empresas donde la cuenta está desactivada", async () => {
    await User.updateOne({ email: "admin@tekzaya.test" }, { $set: { status: "disabled" } });
    await request(app).post("/api/v1/public/lookup").send({ email: "admin@tekzaya.test" }).expect(202);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sentMail()).toHaveLength(0);
  });
});

describe("catálogo público (plan SaaS §9.1)", () => {
  it("la landing lee los planes públicos sin sesión ni empresa", async () => {
    const plans = (await request(app).get("/api/v1/public/plans").expect(200)).body as { code: string; prices: unknown[] }[];
    expect(plans.map((plan) => plan.code)).toEqual(["basic", "pro", "enterprise"]);
    expect(plans[0]!.prices).toHaveLength(2);
  });
});
