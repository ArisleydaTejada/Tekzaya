import { expect, test } from "@playwright/test";
import { storageStateOf } from "./accounts";

/**
 * Recorrido 15 · Plan y facturación (plan SaaS F2).
 * La semilla deja la demo en Profesional: la administradora ve su plan, el uso
 * frente a los límites y cuánto costaría otro plan, con el aviso de demostración.
 */
test.use({ storageState: storageStateOf("admin") });

test("la administradora ve su plan, el uso y la comparación de planes", async ({ page }) => {
  await page.goto("/tablero");
  await page.getByRole("navigation", { name: "Administración" }).getByRole("link", { name: "Plan y facturación" }).click();
  await expect(page).toHaveURL(/\/administracion\/plan$/);

  await expect(page.getByRole("note").filter({ hasText: "Modo demostración: no se realizan cobros reales." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Profesional" })).toBeVisible();
  await expect(page.getByRole("meter", { name: "Técnicos" })).toBeVisible();

  // Precio fijo por plan, con un tope de técnicos; no se elige cuántos.
  await page.getByRole("radio", { name: "Anual" }).click();
  const pro = page.getByRole("listitem").filter({ has: page.getByRole("heading", { level: 3, name: "Profesional" }) });
  await expect(pro.getByText("/ año")).toBeVisible();
  await expect(pro.getByText(/Equivale a \$[\d.,]+ al mes/)).toBeVisible();
  await expect(pro.getByText("Hasta 50 técnicos")).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "¿Cuántos técnicos?" })).toHaveCount(0);

  // Bajar a Básico avisa lo que se pierde.
  const basic = page.getByRole("listitem").filter({ has: page.getByRole("heading", { level: 3, name: "Básico" }) });
  await expect(basic.getByText(/Perderías: .*Inventario de repuestos/)).toBeVisible();
});

test.describe("fuera del plan", () => {
  test.use({ storageState: storageStateOf("employee") });

  test("quien no administra no entra a la facturación", async ({ page }) => {
    await page.goto("/administracion/plan");
    await expect(page).toHaveURL(/\/tablero$/);
  });
});
