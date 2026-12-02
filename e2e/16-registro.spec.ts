import { expect, test } from "@playwright/test";

/**
 * Recorrido 16 · Registro de una empresa (plan SaaS F3, DoD §5.5):
 * registro → verificación del correo → asistente → primer ticket.
 *
 * El correo no sale de la API de pruebas: se lee de su bandeja en memoria. El
 * enlace abre el subdominio de la empresa nueva (`<slug>.localhost`), que
 * Chromium resuelve solo, y ahí queda la sesión.
 */

const SLUG = `ferreteria-${Date.now().toString(36)}`;
const ADMIN = { name: "Fabiola Norte", email: `fabiola@${SLUG}.test`, password: "Ferreteria2026" };

test("una empresa se registra, confirma su correo, pasa el asistente y crea su primer ticket", async ({ page }) => {
  // ── Registro ──
  await page.goto("/registro");
  await page.getByLabel("Nombre de la empresa").fill("Ferretería Norte");
  await page.getByLabel("Dirección de tu espacio").fill(SLUG);
  await expect(page.getByText("Disponible")).toBeVisible();
  await page.getByLabel("Tu nombre").fill(ADMIN.name);
  await page.getByLabel("Tu correo de trabajo").fill(ADMIN.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(ADMIN.password);
  await page.getByRole("button", { name: "Crear mi espacio" }).click();
  await expect(page.getByRole("heading", { name: "Revisa tu correo" })).toBeVisible();

  // ── El correo de verificación ──
  const { mail } = (await (await page.request.get(`/api/v1/public/test/last-mail?to=${encodeURIComponent(ADMIN.email)}`)).json()) as {
    mail: { text: string } | null;
  };
  const link = /https?:\/\/\S+\/verificar\?token=\S+/.exec(mail!.text)![0];
  expect(new URL(link).hostname).toBe(`${SLUG}.localhost`);

  // ── Verificar abre la empresa ya con sesión y lleva al asistente ──
  await page.goto(link);
  await expect(page).toHaveURL(/\/bienvenida$/);
  await expect(page.getByRole("heading", { name: "Bienvenido a Tekzaya, Fabiola" })).toBeVisible();

  // Paso 1: áreas.
  await page.getByRole("button", { name: "IT y Sistemas" }).click();
  await expect(page.getByRole("list", { name: "Áreas creadas" }).getByText("IT y Sistemas")).toBeVisible();
  await page.getByRole("button", { name: "Siguiente" }).click();

  // Paso 2: invitar a un técnico.
  await page.getByLabel("Nombre").fill("Tomás Técnico");
  await page.getByLabel("Correo").fill(`tomas@${SLUG}.test`);
  await page.getByLabel("Área").selectOption({ label: "IT y Sistemas" });
  await page.getByRole("button", { name: "Invitar" }).click();
  await expect(page.getByText(`Invitación enviada a tomas@${SLUG}.test`)).toBeVisible();
  await page.getByRole("button", { name: "Siguiente" }).click();

  // Paso 3: datos de ejemplo, y terminar.
  await page.getByRole("button", { name: "Cargar datos de ejemplo" }).click();
  await expect(page.getByText("Datos de ejemplo cargados")).toBeVisible();
  await page.getByRole("button", { name: "Terminar y crear el primer ticket" }).click();

  // ── El primer ticket propio ──
  await expect(page).toHaveURL(/\/tickets\/nuevo$/);
  await page.getByLabel("Título / asunto").fill("El router de la tienda se reinicia solo");
  await page.getByLabel("Descripción").fill("Desde ayer se reinicia cada media hora y se cae el sistema de caja.");
  await page.getByLabel("Área de destino").selectOption({ label: "IT y Sistemas" });
  await page.getByRole("button", { name: "Enviar solicitud" }).click();
  await expect(page.getByRole("heading", { name: "¡Ticket creado!" })).toBeVisible();

  // Terminado el asistente, ya no vuelve a abrirse. En el host de la empresa:
  // `localhost` a secas es otra empresa y ahí no hay sesión.
  await page.goto(`${new URL(link).origin}/tablero`);
  await expect(page).toHaveURL(/\/tablero$/);
});

test("el login de una empresa que no existe ofrece buscar el espacio propio", async ({ page }) => {
  await page.goto(`http://nadie-${Date.now().toString(36)}.localhost:5174/ingresar`);
  await expect(page.getByRole("heading", { name: "Esta empresa no existe en Tekzaya" })).toBeVisible();
  await page.getByRole("link", { name: "Buscar mi espacio" }).click();
  await page.getByLabel("Correo electrónico").fill("alguien@ejemplo.com");
  await page.getByRole("button", { name: "Enviarme los enlaces" }).click();
  await expect(page.getByRole("heading", { name: "Revisa tu correo" })).toBeVisible();
});
