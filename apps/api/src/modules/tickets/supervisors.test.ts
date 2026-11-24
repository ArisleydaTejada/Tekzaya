import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Area } from "../../models/area.model";
import { connect, disconnect, loginAs, resetDatabase, seedTicket, type Fixture } from "../../test/fixtures";

/**
 * Los supervisores atienden tickets solo si su área lo permite
 * (`supervisorsAttend`, activado por omisión).
 */

let fixture: Fixture;

beforeAll(connect);
afterAll(disconnect);
beforeEach(async () => {
  fixture = await resetDatabase();
});

async function itTicket() {
  return seedTicket({ areaId: fixture.areas.it, requesterId: fixture.users.employeeVentas.id });
}

describe("supervisores que atienden tickets", () => {
  it("por omisión el supervisor toma tickets y aparece en el reparto", async () => {
    const ticket = await itTicket();
    const supervisor = await loginAs(fixture.users.supIt.email);

    const detail = await supervisor.get(`/api/v1/tickets/${String(ticket._id)}`).expect(200);
    expect(detail.body.permissions.selfAssign).toBe(true);
    await supervisor.post(`/api/v1/tickets/${String(ticket._id)}/take`).expect(200);

    const workload = await supervisor.get(`/api/v1/areas/${String(fixture.areas.it)}/workload`).expect(200);
    expect(JSON.stringify(workload.body)).toContain(String(fixture.users.supIt.id));
  });

  it("si el área no lo permite, no toma, no se le asigna y no entra en el reparto", async () => {
    const admin = await loginAs(fixture.users.admin.email);
    const updated = await admin.patch(`/api/v1/admin/areas/${String(fixture.areas.it)}`).send({ supervisorsAttend: false }).expect(200);
    expect(updated.body.items.find((area: { id: string }) => area.id === String(fixture.areas.it)).supervisorsAttend).toBe(false);
    expect((await Area.findById(fixture.areas.it).lean())!.supervisorsAttend).toBe(false);

    const ticket = await itTicket();
    const supervisor = await loginAs(fixture.users.supIt.email);

    const detail = await supervisor.get(`/api/v1/tickets/${String(ticket._id)}`).expect(200);
    expect(detail.body.permissions.selfAssign).toBe(false);
    // Sigue supervisando: reparte el trabajo.
    expect(detail.body.permissions.manageAssignees).toBe(true);

    const take = await supervisor.post(`/api/v1/tickets/${String(ticket._id)}/take`);
    expect(take.status).toBe(403);
    expect(take.body.error.message).toContain("los supervisores no atienden");

    const assignSelf = await supervisor
      .put(`/api/v1/tickets/${String(ticket._id)}/assignees`)
      .send({ assigneeIds: [String(fixture.users.supIt.id)] });
    expect(assignSelf.status).toBe(422);
    await supervisor
      .put(`/api/v1/tickets/${String(ticket._id)}/assignees`)
      .send({ assigneeIds: [String(fixture.users.agentIt.id)] })
      .expect(200);

    const workload = await supervisor.get(`/api/v1/areas/${String(fixture.areas.it)}/workload`).expect(200);
    expect(JSON.stringify(workload.body)).not.toContain(String(fixture.users.supIt.id));
    expect(JSON.stringify(workload.body)).toContain(String(fixture.users.agentIt.id));
  });
});
