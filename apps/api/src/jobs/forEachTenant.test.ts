import { DEFAULT_SETTINGS } from "@tekzaya/shared";
import { Types } from "mongoose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Area } from "../models/area.model";
import { Settings, settingsId } from "../models/support.models";
import { Tenant } from "../models/tenant.model";
import { User } from "../models/user.model";
import { getSettings } from "../modules/settings/settings.service";
import { currentTenantId, runAsTenant } from "../tenancy/context";
import { connect, createTenant, disconnect, resetDatabase, seedTicket, type Fixture } from "../test/fixtures";
import { forEachTenant } from "./forEachTenant";
import { runSlaWatch } from "./sla.job";

/** Los trabajos programados corren por empresa, con la configuración de cada una (plan SaaS §3.5). */

let fixture: Fixture;
let tokyo: Types.ObjectId;

beforeAll(async () => {
  await connect();
  fixture = await resetDatabase();
  tokyo = await createTenant("tokio");
  await runAsTenant(tokyo, async () => {
    await Settings.create({
      ...DEFAULT_SETTINGS,
      _id: settingsId(),
      businessHours: { ...DEFAULT_SETTINGS.businessHours, timezone: "Asia/Tokyo" },
    });
    const area = await Area.create({ name: "IT", color: "#000000" });
    const user = await User.create({ name: "Kenji", email: "k@tokio.test", areaId: area._id, status: "active" });
    // Dos tickets vencidos hace una semana.
    for (let i = 0; i < 2; i++) {
      await seedTicket({ areaId: area._id, requesterId: user._id, createdAt: new Date(Date.now() - 7 * 86_400_000) });
    }
  });
  await seedTicket({
    areaId: fixture.areas.it,
    requesterId: fixture.users.employeeIt.id,
    createdAt: new Date(Date.now() - 7 * 86_400_000),
  });
  // Una empresa suspendida no corre trabajos.
  await createTenant("dormida").then((id) => Tenant.updateOne({ _id: id }, { $set: { status: "suspended" } }));
});
afterAll(disconnect);

describe("trabajos por empresa", () => {
  it("cada empresa corre con su zona horaria", async () => {
    const zones = await forEachTenant("zona", async () => (await getSettings()).businessHours.timezone);
    expect(zones).toEqual({ prueba: DEFAULT_SETTINGS.businessHours.timezone, tokio: "Asia/Tokyo" });
  });

  it("cada pasada solo ve los tickets de su empresa", async () => {
    const results = await forEachTenant("sla", () => runSlaWatch());
    expect(results["prueba"]).toMatchObject({ scanned: 1 });
    expect(results["tokio"]).toMatchObject({ scanned: 2 });
  });

  it("si una empresa falla, las demás siguen", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const results = await forEachTenant("frágil", async () => {
      if (String(currentTenantId()) === String(tokyo)) throw new Error("datos raros");
      return "bien";
    });
    quiet.mockRestore();
    expect(results).toEqual({ prueba: "bien", tokio: "error" });
  });
});
