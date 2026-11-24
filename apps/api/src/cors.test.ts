import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, connect, disconnect } from "./test/fixtures";

beforeAll(connect);
afterAll(disconnect);

describe("CORS", () => {
  it("la landing puede llamar a /public, y solo ahí", async () => {
    const preflight = await request(app)
      .options("/api/v1/public/signup")
      .set("Origin", "http://localhost:4321")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type");
    expect(preflight.headers["access-control-allow-origin"]).toBe("http://localhost:4321");

    const check = await request(app).get("/api/v1/public/slug-check?slug=acme").set("Origin", "http://localhost:4321");
    expect(check.headers["access-control-allow-origin"]).toBe("http://localhost:4321");

    const tenant = await request(app).get("/api/v1/auth/tenant").set("Origin", "http://localhost:4321");
    expect(tenant.headers["access-control-allow-origin"]).not.toBe("http://localhost:4321");
  });
});
