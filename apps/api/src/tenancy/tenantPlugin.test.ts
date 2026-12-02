import { Types } from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Area } from "../models/area.model";
import { nextNumber } from "../models/counter.model";
import { Ticket } from "../models/ticket.model";
import { User } from "../models/user.model";
import { connect, createTenant, disconnect, resetDatabase, seedTicket, type Fixture } from "../test/fixtures";
import { MissingTenantError, runAsPlatform, runAsTenant, setTestTenant } from "./context";

/**
 * El plugin es la barrera entre empresas (plan SaaS §3.3): si falla, una empresa
 * ve los datos de otra. Por eso se prueba cada tipo de operación.
 */

let fixture: Fixture;
let acme: Types.ObjectId;
let beta: Types.ObjectId;
let betaArea: Types.ObjectId;
let betaUser: Types.ObjectId;

beforeAll(async () => {
  await connect();
  fixture = await resetDatabase();
  acme = fixture.tenantId;
  beta = await createTenant("beta");

  await runAsTenant(beta, async () => {
    // El mismo nombre de área y el mismo correo que en la otra empresa: el índice
    // único es por empresa.
    const area = await Area.create({ name: "IT y Sistemas", color: "#000000" });
    betaArea = area._id;
    const user = await User.create({
      name: "Beto Beta",
      email: fixture.users.admin.email,
      areaId: area._id,
      role: "admin",
      status: "active",
    });
    betaUser = user._id;
    await seedTicket({ areaId: area._id, requesterId: user._id, title: "Ticket de Beta" });
  });
  await seedTicket({ areaId: fixture.areas.it, requesterId: fixture.users.employeeIt.id, title: "Ticket de Acme" });
});
afterAll(async () => {
  setTestTenant(fixture.tenantId);
  await disconnect();
});

// `async` y `await` dentro: una consulta de mongoose se ejecuta al esperarla, y
// tiene que ser dentro del contexto.
const inBeta = <T>(fn: () => PromiseLike<T>) => runAsTenant(beta, async () => await fn());

describe("sin contexto de empresa", () => {
  it("toda consulta falla en vez de leer todas las empresas", async () => {
    setTestTenant(null);
    try {
      await expect(Ticket.find().lean()).rejects.toBeInstanceOf(MissingTenantError);
      await expect(Ticket.countDocuments()).rejects.toBeInstanceOf(MissingTenantError);
      await expect(Ticket.updateMany({}, { $set: { priority: "low" } })).rejects.toBeInstanceOf(MissingTenantError);
      await expect(Ticket.deleteMany({})).rejects.toBeInstanceOf(MissingTenantError);
      await expect(Ticket.aggregate([{ $count: "n" }])).rejects.toBeInstanceOf(MissingTenantError);
      await expect(Area.create({ name: "Huérfana", color: "#fff" })).rejects.toBeInstanceOf(MissingTenantError);
      await expect(nextNumber("ticket")).rejects.toBeInstanceOf(MissingTenantError);
    } finally {
      setTestTenant(fixture.tenantId);
    }
  });
});

describe("dentro de una empresa", () => {
  it("las lecturas solo ven lo suyo, también por id", async () => {
    const titles = await inBeta(() => Ticket.find().distinct("title"));
    expect(titles).toEqual(["Ticket de Beta"]);

    const acmeTicket = await Ticket.findOne().lean();
    expect(acmeTicket?.title).toBe("Ticket de Acme");
    expect(await inBeta(() => Ticket.findById(acmeTicket!._id).lean())).toBeNull();
    expect(await inBeta(() => Ticket.exists({ _id: acmeTicket!._id }))).toBeNull();
  });

  it("un filtro con otra empresa no la abre", async () => {
    expect(await inBeta(() => Ticket.countDocuments({ tenantId: acme }))).toBe(0);
  });

  it("las escrituras no alcanzan a la otra empresa", async () => {
    const acmeTicket = await Ticket.findOne().lean();
    const updated = await inBeta(() =>
      Ticket.updateOne({ _id: acmeTicket!._id }, { $set: { title: "Pisado" } }),
    );
    expect(updated.matchedCount).toBe(0);
    await inBeta(() => Ticket.deleteMany({}));
    expect(await Ticket.countDocuments()).toBe(1);
    // Se repone lo borrado para las pruebas siguientes.
    await inBeta(() => seedTicket({ areaId: betaArea, requesterId: betaUser, title: "Ticket de Beta" }));
  });

  it("las agregaciones se filtran, también en sus $lookup", async () => {
    const rows = await inBeta(() =>
      Ticket.aggregate<{ title: string; people: unknown[] }>([
        // `$lookup` sin condición: sin el filtro traería a las personas de todas.
        { $lookup: { from: "users", pipeline: [{ $project: { _id: 1 } }], as: "people" } },
        { $project: { title: 1, people: 1 } },
      ]),
    );
    expect(rows.map((row) => row.title)).toEqual(["Ticket de Beta"]);
    expect(rows[0]!.people).toHaveLength(1);
  });

  it("los documentos nuevos se quedan en su empresa y no se pueden mover a otra", async () => {
    const area = await inBeta(() => Area.create({ name: "Ventas", color: "#111111" }));
    // `tenantId` lo añade el plugin: los tipos inferidos del esquema no lo conocen.
    expect(String(area.get("tenantId"))).toBe(String(beta));

    const foreign = { name: "Colada", color: "#222222", tenantId: acme } as never;
    await expect(inBeta(() => Area.create(foreign))).rejects.toThrow(/otra empresa/);
    await expect(inBeta(() => Area.insertMany([foreign]))).rejects.toThrow(/otra empresa/);
  });

  it("cada empresa numera desde 1", async () => {
    const first = await inBeta(() => nextNumber("asset"));
    const second = await inBeta(() => nextNumber("asset"));
    expect([first, second]).toEqual([1, 2]);
    expect(await nextNumber("asset")).toBe(1);
  });
});

describe("modo plataforma", () => {
  it("ve todas las empresas, pero solo cuando se pide", async () => {
    const titles = await runAsPlatform(async () => await Ticket.find().distinct("title"));
    expect(titles.sort()).toEqual(["Ticket de Acme", "Ticket de Beta"]);
  });
});
