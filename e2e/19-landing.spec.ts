import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Recorrido 19 · Landing (plan SaaS F6): las secciones, los precios leídos de la
 * API, el selector anual, "¿cuántos técnicos?", el camino a la prueba gratis, las
 * páginas legales, SEO y accesibilidad (axe, AA) también a 360 px.
 */

const LANDING = "http://localhost:4322";
const WEB = "http://localhost:5174";

async function audit(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const report = results.violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id} · ${node.target.join(" ")} · ${node.failureSummary?.split("\n")[1]?.trim() ?? ""}`),
  );
  expect(report).toEqual([]);
}

/** Los bloques entran al verlos: se recorre la página para que todo quede pintado antes de auditar. */
async function scrollThrough(page: Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      // Sin animación: la página usa desplazamiento suave y cada paso cortaría el anterior.
      window.scrollTo({ top: y, behavior: "instant" });
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  });
  await page.waitForTimeout(700);
}

test("la portada lleva a la prueba gratis y muestra los precios de la API", async ({ page }) => {
  await page.goto(LANDING);
  await expect(page).toHaveTitle(/Tekzaya/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cada solicitud atendida a tiempo. Cada equipo funcionando.");

  // La acción principal lleva al registro de la app.
  const cta = page.getByRole("link", { name: /Prueba 14 días gratis/ }).first();
  await expect(cta).toHaveAttribute("href", `${WEB}/registro`);

  for (const name of ["¿Te suena?", "Un solo producto: tickets y mantenimiento, conectados.", "Así funciona, en tres pasos.", "Lo que hace la diferencia.", "Un precio por empresa, no por persona.", "Preguntas frecuentes"]) {
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  }

  // Precios: los de la semilla de la API, fijos por empresa.
  const pricing = page.locator("#precios");
  const pro = pricing.getByRole("listitem").filter({ has: page.getByRole("heading", { level: 3, name: "Profesional" }) });
  await expect(pro.getByText("$60", { exact: true })).toBeVisible();
  await expect(pro.getByText("Hasta 50 técnicos")).toBeVisible();
  await pricing.getByText("Anual · 2 meses gratis").click();
  await expect(pro.getByText("$600", { exact: true })).toBeVisible();
  await expect(pro.getByText("$60", { exact: true })).toBeHidden();

  // ¿Cuántos técnicos? → el plan que alcanza.
  await pricing.getByLabel("¿Cuántos técnicos tiene tu equipo?").fill("3");
  await expect(pricing.getByText("Con 3 técnicos, te alcanza el plan Básico.")).toBeVisible();
  await pricing.getByLabel("¿Cuántos técnicos tiene tu equipo?").fill("12");
  await expect(pricing.getByText("Con 12 técnicos, te alcanza el plan Profesional.")).toBeVisible();

  // Preguntas: nativas, se abren con un clic.
  await page.getByText("¿Los solicitantes pagan?").click();
  await expect(page.getByText(/Las personas que solo piden ayuda son ilimitadas/)).toBeVisible();

  // SEO: descripción, Open Graph absoluto y datos estructurados con los precios.
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Prueba 14 días gratis/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /^http:\/\/localhost:4322\//);
  const jsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}");
  expect(jsonLd["@type"]).toBe("SoftwareApplication");
  expect(jsonLd.offers).toHaveLength(3);
});

test("páginas legales, sitemap y robots", async ({ page, request }) => {
  await page.goto(LANDING);
  await page.getByRole("contentinfo").getByRole("link", { name: "Términos de servicio" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Términos de servicio" })).toBeVisible();
  await expect(page.getByRole("note")).toContainText("proyecto académico");
  await page.goto(`${LANDING}/privacidad`);
  await expect(page.getByRole("heading", { level: 1, name: "Política de privacidad" })).toBeVisible();

  const sitemap = await (await request.get(`${LANDING}/sitemap.xml`)).text();
  expect(sitemap).toContain("<loc>http://localhost:4322/terminos</loc>");
  expect(await (await request.get(`${LANDING}/robots.txt`)).text()).toContain("Sitemap: http://localhost:4322/sitemap.xml");
});

test.describe("accesibilidad", () => {
  test("portada sin infracciones AA", async ({ page }) => {
    await page.goto(LANDING);
    await scrollThrough(page);
    await audit(page);
  });

  test("términos sin infracciones AA", async ({ page }) => {
    await page.goto(`${LANDING}/terminos`);
    await audit(page);
  });

  test.describe("360 px", () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test("la portada no desborda y el menú funciona", async ({ page }) => {
      await page.goto(LANDING);
      await scrollThrough(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, "la página entera no debe desplazarse de lado").toBeLessThanOrEqual(0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByText("Menú", { exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Menú" }).getByRole("link", { name: "Precios" })).toBeVisible();
      await audit(page);
    });
  });
});
