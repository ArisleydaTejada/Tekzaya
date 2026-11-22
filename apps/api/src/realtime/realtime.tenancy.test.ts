import { REALTIME_EVENTS, type TicketUpdatedEvent } from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";
import { io as connectClient, type Socket } from "socket.io-client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Area } from "../models/area.model";
import { User } from "../models/user.model";
import { runAsTenant } from "../tenancy/context";
import { app, connect, createTenant, disconnect, PASSWORD, resetDatabase, type Fixture } from "../test/fixtures";
import { attachRealtime, closeRealtime, emitTicketUpdated } from "./realtime";

/**
 * Definición de listo de F1 (plan SaaS §3.8): un evento de una empresa no llega a
 * un cliente de otra, aunque se emita a una sala con el id de algo suyo.
 */

let fixture: Fixture;
let server: HttpServer;
let url: string;
let betaTenant: Types.ObjectId;
let betaArea: Types.ObjectId;
const sockets: Socket[] = [];

async function cookieOf(slug: string, email: string, password: string): Promise<string> {
  const response = await request(app).post("/api/v1/auth/login").set("X-Tenant", slug).send({ email, password });
  if (response.status !== 200) throw new Error(`No se pudo entrar en ${slug}`);
  return (response.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]).join("; ");
}

async function open(slug: string, cookie: string): Promise<Socket> {
  const socket = connectClient(url, {
    path: "/socket.io",
    transports: ["websocket"],
    extraHeaders: { cookie, "x-tenant": slug },
    reconnection: false,
  });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}

/** Los eventos que llegan en la ventana de espera. */
function collect(socket: Socket): TicketUpdatedEvent[] {
  const received: TicketUpdatedEvent[] = [];
  socket.on(REALTIME_EVENTS.ticketUpdated, (event: TicketUpdatedEvent) => received.push(event));
  return received;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

beforeAll(async () => {
  await connect();
  fixture = await resetDatabase();
  betaTenant = await createTenant("beta");
  await runAsTenant(betaTenant, async () => {
    betaArea = (await Area.create({ name: "IT y Sistemas", color: "#123456" }))._id;
    await User.create({
      name: "Bruno Beta",
      email: "bruno@beta.test",
      passwordHash: await bcrypt.hash(PASSWORD, 4),
      areaId: betaArea,
      role: "admin",
      status: "active",
    });
  });

  server = createServer(app);
  attachRealtime(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  url = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  closeRealtime();
  await new Promise((resolve) => server.close(resolve));
  await disconnect();
});

describe("tiempo real por empresa", () => {
  it("un evento de una empresa no llega a otra, aunque apunte a un área suya", async () => {
    const own = collect(await open("beta", await cookieOf("beta", "bruno@beta.test", PASSWORD)));
    const other = collect(await open("prueba", await cookieOf("prueba", fixture.users.admin.email, PASSWORD)));

    const event = (areaId: Types.ObjectId): TicketUpdatedEvent => ({
      ticketId: String(new Types.ObjectId()),
      number: 1,
      areaId: String(areaId),
      status: "open",
      lastActivityAt: new Date().toISOString(),
    });

    // Desde la empresa de pruebas, con el id del área de Beta: no debe salir de ella.
    emitTicketUpdated(event(betaArea));
    // Desde Beta, a su área: sí le llega a Beta y a nadie más.
    runAsTenant(betaTenant, () => emitTicketUpdated(event(betaArea)));
    await settle();

    expect(own).toHaveLength(1);
    expect(other).toHaveLength(0);
  });

  it("el socket exige que la cookie sea de la empresa del host", async () => {
    const cookie = await cookieOf("prueba", fixture.users.admin.email, PASSWORD);
    await expect(open("beta", cookie)).rejects.toThrow(/unauthenticated/);
  });
});
