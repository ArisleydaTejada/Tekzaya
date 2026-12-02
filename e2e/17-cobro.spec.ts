import { expect, test, type Page } from "@playwright/test";

/**
 * Recorrido 17 · Cobro simulado (plan SaaS F4, DoD §7.8):
 * prueba → pago → renovación fallida → past_due → solo lectura → pago → active,
 * adelantando el reloj de facturación con los controles de la demostración.
 *
 * Corre en una empresa recién registrada para no tocar la de la demo, que el
 * resto de los recorridos necesita al día.
 */

const SLUG = `cobro-${Date.now().toString(36)}`;
const ADMIN = { name: "Carla Cobro", email: `carla@${SLUG}.test`, password: "CobroSimulado2026" };

async function newCompany(page: Page): Promise<string> {
  const signup = await page.request.post("/api/v1/public/signup", {
    data: { companyName: "Cobros del Norte", slug: SLUG, ...ADMIN },
  });
  expect(signup.ok()).toBe(true);
  const { mail } = (await (await page.request.get(`/api/v1/public/test/last-mail?to=${encodeURIComponent(ADMIN.email)}`)).json()) as {
    mail: { text: string } | null;
  };
  const link = /https?:\/\/\S+\/verificar\?token=\S+/.exec(mail!.text)![0];
  await page.goto(link);
  await expect(page).toHaveURL(/\/bienvenida$/);
  const origin = new URL(link).origin;
  // El asistente no es lo que se prueba aquí. Desde el navegador: Node no resuelve
  // `<slug>.localhost`, Chromium sí.
  const completed = await page.evaluate(async () => (await fetch("/api/v1/onboarding/complete", { method: "POST" })).ok);
  expect(completed).toBe(true);
  return origin;
}

const demoNote = (page: Page) => page.getByRole("note").filter({ hasText: "Modo demostración: no se realizan cobros reales." });

test("prueba, pago, renovación fallida, solo lectura y pago de la factura", async ({ page }) => {
  const origin = await newCompany(page);

  // ── En prueba: elige el Profesional ──
  await page.goto(`${origin}/administracion/plan`);
  await expect(demoNote(page)).toBeVisible();
  await expect(page.getByText(/Estás en la prueba gratis del plan Profesional/)).toBeVisible();
  const pro = page.getByRole("listitem").filter({ has: page.getByRole("heading", { level: 3, name: "Profesional" }) });
  await pro.getByRole("link", { name: "Elegir Profesional" }).click();
  await expect(page).toHaveURL(/\/facturacion\/pagar\?plan=pro/);
  await expect(demoNote(page)).toBeVisible();

  // Un número cualquiera no se acepta.
  await page.getByLabel("Número de la tarjeta").fill("4111 1111 1111 1111");
  await page.getByLabel("Vencimiento (MM/AA)").fill("12/30");
  await page.getByLabel("CVC").fill("123");
  await page.getByRole("button", { name: /^Pagar \$[\d.,]+$/ }).click();
  await expect(page.getByText("Usa una tarjeta de prueba")).toBeVisible();

  // La 0341 aprueba el primer pago y falla en la renovación.
  await page.getByRole("button", { name: "Usar la tarjeta 4000 0000 0000 0341" }).click();
  await page.getByRole("button", { name: /^Pagar \$[\d.,]+$/ }).click();
  await expect(page.getByText("Procesando pago…")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();
  await expect(page.getByText(/Se emitió la factura FAC-0001/)).toBeVisible();
  await page.getByRole("link", { name: "Volver a Plan y facturación" }).click();

  // ── La renovación falla: pago pendiente, todo sigue funcionando ──
  await page.getByRole("button", { name: "Ir a la próxima renovación" }).click();
  await expect(page.getByText(/Resultado: pago fallido \(FAC-0002\)/)).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "La factura FAC-0002" })).toBeVisible();
  await page.goto(`${origin}/tablero`);
  await expect(page.getByText(/Hay un pago pendiente\. Desde el/)).toBeVisible();

  // ── Siete días después: solo lectura ──
  await page.goto(`${origin}/administracion/plan`);
  await page.getByRole("spinbutton", { name: "Días a adelantar" }).fill("7");
  await page.getByRole("button", { name: "Adelantar el reloj" }).click();
  await expect(page.getByText(/Resultado: solo lectura/)).toBeVisible();

  await page.goto(`${origin}/tickets/nuevo`);
  await expect(page.getByText(/Tu empresa está en solo lectura/).first()).toBeVisible();
  await page.getByLabel("Título / asunto").fill("La caja registradora no enciende");
  await page.getByLabel("Descripción").fill("Desde esta mañana la caja de la entrada no enciende.");
  await page.getByLabel("Área de destino").selectOption({ label: "General" });
  await page.getByRole("button", { name: "Enviar solicitud" }).click();
  await expect(page.getByText(/puedes ver y exportar, pero no crear ni cambiar nada/).first()).toBeVisible();

  // ── Pagar la factura con otra tarjeta: vuelve a active ──
  await page.goto(`${origin}/administracion/plan`);
  await page.getByRole("link", { name: "Pagar ahora" }).click();
  await expect(page).toHaveURL(/\/facturacion\/pagar\?factura=FAC-0002/);
  await expect(demoNote(page)).toBeVisible();
  await page.getByLabel("Otra tarjeta de prueba").check();
  await page.getByRole("button", { name: "Usar la tarjeta 4242 4242 4242 4242" }).click();
  await page.getByRole("button", { name: /^Pagar \$[\d.,]+$/ }).click();
  await expect(page.getByRole("heading", { name: "Pago aprobado" })).toBeVisible();

  await page.getByRole("link", { name: "Volver a Plan y facturación" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "no se pudo cobrar" })).toHaveCount(0);
  const invoices = page.getByRole("table");
  await expect(invoices.getByRole("row").filter({ hasText: "FAC-0002" }).getByText("Pagada")).toBeVisible();

  // Ya se puede crear.
  await page.goto(`${origin}/tickets/nuevo`);
  await page.getByLabel("Título / asunto").fill("La caja registradora no enciende");
  await page.getByLabel("Descripción").fill("Desde esta mañana la caja de la entrada no enciende.");
  await page.getByLabel("Área de destino").selectOption({ label: "General" });
  await page.getByRole("button", { name: "Enviar solicitud" }).click();
  await expect(page.getByRole("heading", { name: "¡Ticket creado!" })).toBeVisible();
});
