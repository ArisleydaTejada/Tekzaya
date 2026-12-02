import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";
import { DEMO_PASSWORD } from "./accounts";

/**
 * Recorrido 18 · Consola de plataforma (plan SaaS F5): dos pasos, resumen con
 * indicadores, ficha de un cliente y suplantación auditada. La semilla deja un
 * operador con una clave TOTP conocida; el código se calcula aquí como lo haría
 * la aplicación del teléfono.
 */

const CONSOLE = "http://localhost:5176";
const OPERATOR = { email: "consola@tekzaya.com", totpSecret: "JBSWY3DPEHPK3PXPTEKZAYADEMOCONSO" };

function base32(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totp(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("la operadora entra con dos pasos, revisa un cliente y lo ve como uno de sus usuarios", async ({ page, context }) => {
  await page.goto(CONSOLE);
  await expect(page.getByRole("heading", { name: "Consola de Tekzaya" })).toBeVisible();
  await page.getByLabel("Correo").fill(OPERATOR.email);
  await page.getByLabel("Contraseña").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Continuar" }).click();

  // La contraseña sola no basta.
  await page.getByLabel("Código de verificación").fill(totp(OPERATOR.totpSecret));
  await page.getByRole("button", { name: "Entrar" }).click();

  // ── Resumen ──
  await expect(page.getByRole("heading", { level: 1, name: "Resumen" })).toBeVisible();
  await expect(page.getByText("MRR (ingreso mensual recurrente)")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Evolución del MRR" })).toBeVisible();

  // ── Clientes → ficha ──
  await page.getByRole("navigation", { name: "Consola" }).getByRole("link", { name: "Clientes" }).click();
  const table = page.getByRole("table", { name: "Clientes" });
  await expect(table.getByRole("link", { name: "Beta Industrial" })).toBeVisible();
  await table.getByRole("link", { name: "Tekzaya Demo" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Tekzaya Demo" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Uso frente a límites" })).toBeVisible();

  // ── Suplantar: motivo obligatorio, otra pestaña, solo lectura ──
  await page.getByLabel("Motivo (queda en la auditoría)").fill("Revisar un ticket que el cliente no encuentra");
  const [tenantPage] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("button", { name: "Abrir sesión de 30 minutos" }).click(),
  ]);
  await expect(tenantPage.getByText(/Estás viendo Tekzaya como .* · solo lectura/)).toBeVisible();
  await expect(tenantPage).toHaveURL(/\/tablero$/);
  await tenantPage.close();

  // ── Queda en la auditoría ──
  await page.getByRole("navigation", { name: "Consola" }).getByRole("link", { name: "Auditoría" }).click();
  await expect(page.getByRole("table", { name: "Auditoría" }).getByText("tenant.impersonated").first()).toBeVisible();
});
