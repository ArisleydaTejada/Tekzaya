import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { storageStateOf, type Role } from "./accounts";
import { mockMaintenanceAi } from "./aiMocks";

/**
 * Accesibilidad (spec §13): contraste AA, controles con nombre y 360 px.
 *
 * axe revisa cada pantalla principal en los dos temas. No sustituye recorrerla
 * con teclado y lector de pantalla, pero sí impide que vuelva a colarse un
 * contraste insuficiente o un campo sin etiqueta sin que nadie lo note.
 */

const PAGES: {
  name: string;
  path: string;
  role: Role;
  /** Antes de abrir la página: simular la IA, que la API de los E2E no tiene. */
  setup?: (page: Page) => Promise<void>;
  ready?: (page: Page) => Promise<void>;
}[] = [
  { name: "tablero (supervisor)", path: "/tablero", role: "supervisor" },
  { name: "tablero (empleado)", path: "/tablero", role: "employee" },
  { name: "tablero (solicitante)", path: "/tablero", role: "requester" },
  { name: "mis solicitudes (solicitante)", path: "/tickets", role: "requester" },
  { name: "tickets · lista", path: "/tickets", role: "supervisor" },
  {
    name: "tickets · kanban",
    path: "/tickets",
    role: "supervisor",
    ready: (page) => page.getByRole("button", { name: "Kanban" }).click(),
  },
  { name: "nuevo ticket", path: "/tickets/nuevo", role: "employee" },
  {
    // El principal de la fusión de la semilla: trae duplicados, responsables y
    // conversación, así que es el detalle con más piezas a la vista.
    name: "detalle de ticket",
    // Todos: la lista abre en "Asignados a mí" y este ticket no es de quien mira.
    path: "/tickets?scope=all",
    role: "admin",
    ready: async (page) => {
      await page.getByRole("textbox", { name: "Buscar tickets" }).fill("Caída general de red");
      await page.getByRole("link", { name: "Caída general de red en el edificio" }).first().click();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByText("Cargando la conversación…")).toHaveCount(0);
    },
  },
  {
    name: "reportes",
    path: "/reportes",
    role: "admin",
    ready: (page) => expect(page.getByLabel("Cargando gráfica")).toHaveCount(0, { timeout: 15_000 }),
  },
  { name: "administración · usuarios", path: "/administracion/usuarios", role: "admin" },
  { name: "administración · configuración", path: "/administracion/configuracion", role: "admin" },
  { name: "perfil", path: "/perfil", role: "employee" },
  {
    name: "activos · inventario",
    path: "/activos",
    role: "supervisor",
    ready: (page) => expect(page.getByLabel("Cargando activos")).toHaveCount(0),
  },
  {
    // La multifuncional de Ventas trae fallas, reparaciones y cambios de estado:
    // es la línea de tiempo más cargada de la semilla.
    name: "activos · ficha",
    path: "/activos",
    role: "supervisor",
    ready: async (page) => {
      await page.getByRole("textbox", { name: "Buscar activos" }).fill("multifuncional");
      await page.getByRole("link", { name: "Impresora multifuncional de Ventas" }).click();
      await expect(page.getByText("Cargando historial…")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Orden activa" })).toBeVisible();
      await expect(page.getByText("Cargando…")).toHaveCount(0);
    },
  },
  {
    name: "nuevo ticket · selector de equipos",
    path: "/tickets/nuevo",
    role: "employee",
    ready: async (page) => {
      await page.getByRole("button", { name: "Vincular un equipo" }).click();
      await expect(page.getByRole("region", { name: "A tu cargo" })).toBeVisible();
    },
  },
  {
    // La semilla no vincula equipos a tickets: el ticket se crea aquí, desde la
    // ficha de la laptop, que es el camino del empleado.
    name: "detalle de ticket · equipo afectado",
    path: "/activos",
    role: "employee",
    ready: async (page) => {
      await page.getByRole("textbox", { name: "Buscar activos" }).fill("Diego Castillo");
      // La búsqueda espera a que se deje de escribir: primero hay que ver solo la suya.
      await expect(page.getByRole("link", { name: /^Laptop / })).toHaveCount(1);
      await page.getByRole("link", { name: /^Laptop / }).click();
      await page.getByRole("link", { name: "Reportar una falla" }).click();
      await page.getByLabel("Título / asunto").fill("La laptop se apaga sola");
      await page.getByLabel("Descripción").fill("Se apaga a los diez minutos de encenderla.");
      await page.getByRole("button", { name: "Enviar solicitud" }).click();
      await page.getByRole("button", { name: "Ir al ticket" }).click();
      await expect(page.getByRole("region", { name: "Equipo afectado" })).toBeVisible();
      await expect(page.getByText("Cargando la conversación…")).toHaveCount(0);
    },
  },
  {
    name: "órdenes de trabajo · lista",
    path: "/ordenes",
    role: "supervisor",
    ready: (page) => expect(page.getByLabel("Cargando órdenes")).toHaveCount(0),
  },
  {
    // Una orden en curso, vista por su supervisor: con los tres formularios de
    // carga (repuestos y servicios externos) a la vista.
    name: "órdenes de trabajo · ficha",
    path: "/ordenes",
    role: "supervisor",
    ready: async (page) => {
      await page.getByLabel("Filtrar por estado").selectOption("in_progress");
      await page.getByRole("cell").getByRole("link", { name: /^OT-\d{4}$/ }).first().click();
      await expect(page.getByRole("heading", { name: "Costo de la orden" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Agregar servicio" })).toBeVisible();
    },
  },
  {
    name: "repuestos · lista",
    path: "/repuestos",
    role: "supervisor",
    ready: (page) => expect(page.getByLabel("Cargando repuestos")).toHaveCount(0),
  },
  {
    // Uno bajo mínimo de la semilla: con la marca, las acciones y el libro.
    name: "repuestos · ficha",
    path: "/repuestos",
    role: "supervisor",
    ready: async (page) => {
      await page.getByRole("link", { name: "Tóner HP 58A" }).click();
      await expect(page.getByText("Cargando movimientos…")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Movimientos" })).toBeVisible();
    },
  },
  {
    name: "preventivos · calendario",
    path: "/preventivos",
    role: "supervisor",
    ready: (page) => expect(page.getByLabel("Cargando calendario")).toHaveCount(0),
  },
  {
    name: "panel de mantenimiento",
    path: "/mantenimiento",
    role: "supervisor",
    ready: (page) => expect(page.getByLabel("Cargando panel")).toHaveCount(0),
  },
  {
    // Las dos tarjetas de IA del módulo 2 (plan A7), con respuestas simuladas.
    name: "activos · ficha con ¿reparar o reemplazar?",
    path: "/activos",
    role: "supervisor",
    setup: mockMaintenanceAi,
    ready: async (page) => {
      await page.getByRole("textbox", { name: "Buscar activos" }).fill("multifuncional");
      await page.getByRole("link", { name: "Impresora multifuncional de Ventas" }).click();
      await page.getByRole("button", { name: "Evaluar con IA" }).click();
      await expect(page.getByRole("list", { name: "Por qué es candidato" })).toBeVisible();
    },
  },
  {
    name: "órdenes de trabajo · estimación de costo",
    path: "/ordenes",
    role: "supervisor",
    setup: mockMaintenanceAi,
    ready: async (page) => {
      await page.getByLabel("Filtrar por estado").selectOption("in_progress");
      await page.getByLabel("Filtrar por tipo").selectOption("corrective");
      await expect(page.getByLabel("Cargando órdenes")).toHaveCount(0);
      await page.getByRole("cell").getByRole("link", { name: /^OT-\d{4}$/ }).first().click();
      await page.getByRole("button", { name: "Estimar costo" }).click();
      await expect(page.getByRole("list", { name: "Reparaciones parecidas" })).toBeVisible();
    },
  },
  {
    // Plan SaaS F3: métodos de acceso, dominios, política y marca.
    name: "administración · acceso",
    path: "/administracion/acceso",
    role: "admin",
    ready: (page) => expect(page.getByRole("heading", { name: "Métodos de acceso" })).toBeVisible(),
  },
  {
    // Plan SaaS F2: plan actual, barras de uso y comparación de planes.
    name: "administración · plan y facturación",
    path: "/administracion/plan",
    role: "admin",
    ready: (page) => expect(page.getByRole("heading", { name: "Uso frente a límites" })).toBeVisible(),
  },
  {
    name: "preventivos · planes",
    path: "/preventivos",
    role: "supervisor",
    ready: async (page) => {
      await page.getByRole("tab", { name: "Planes" }).click();
      await expect(page.getByLabel("Cargando planes")).toHaveCount(0);
    },
  },
];

async function audit(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  // Una línea por elemento: así el fallo dice qué arreglar, no solo cuántos hay.
  const report = results.violations.flatMap((violation) =>
    violation.nodes.map(
      (node) => `${violation.id} · ${node.target.join(" ")} · ${node.failureSummary?.split("\n")[1]?.trim() ?? ""}`,
    ),
  );
  expect(report).toEqual([]);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`tema ${theme === "light" ? "claro" : "oscuro"}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        window.localStorage.setItem("tekzaya-theme", value);
      }, theme);
    });

    test("inicio de sesión", async ({ page }) => {
      await page.goto("/ingresar");
      await expect(page.getByRole("heading", { name: "Bienvenido de nuevo" })).toBeVisible();
      await audit(page);
    });

    // Plan SaaS F3: registro de empresas y búsqueda del espacio propio.
    test("registro de una empresa", async ({ page }) => {
      await page.goto("/registro");
      await page.getByLabel("Nombre de la empresa").fill("Acme");
      await expect(page.getByText(/Disponible|no está disponible|ya está en uso/)).toBeVisible();
      await audit(page);
    });

    test("buscar mi espacio", async ({ page }) => {
      await page.goto("/encontrar");
      await expect(page.getByRole("heading", { name: "Busca tu espacio" })).toBeVisible();
      await audit(page);
    });

    test("página principal y solicitud de demo", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // Las capturas y las secciones entran al verlas: se recorre la página para que todo quede pintado.
      for (const id of ["tickets", "mantenimiento", "juntos", "planes"]) {
        await page.locator(`#${id}`).scrollIntoViewIfNeeded();
      }
      await page.waitForTimeout(700);
      await audit(page);

      await page.getByRole("banner").getByRole("button", { name: "Solicitar demo" }).click();
      const dialog = page.getByRole("dialog", { name: "Solicitar demo" });
      await dialog.getByRole("button", { name: "Enviar solicitud" }).click();
      await expect(dialog.getByText("Escribe tu nombre")).toBeVisible();
      await page.waitForTimeout(400);
      await audit(page);
    });

    for (const target of PAGES) {
      test(target.name, async ({ browser }) => {
        const context = await browser.newContext({ storageState: storageStateOf(target.role) });
        await context.addInitScript((value) => {
          window.localStorage.setItem("tekzaya-theme", value);
        }, theme);
        const page = await context.newPage();
        await target.setup?.(page);
        await page.goto(target.path);
        await page.waitForLoadState("networkidle");
        await target.ready?.(page);
        // Las animaciones de entrada pasan por opacidades intermedias que axe
        // mediría como contraste insuficiente; se audita el estado final.
        await page.waitForTimeout(600);
        await audit(page);
        await context.close();
      });
    }
  });
}

test.describe("360 px de ancho", () => {
  test.use({ viewport: { width: 360, height: 740 }, storageState: storageStateOf("supervisor") });

  for (const path of ["/tablero", "/tickets", "/tickets/nuevo", "/reportes", "/activos", "/ordenes", "/repuestos", "/preventivos", "/mantenimiento"]) {
    test(`${path} no desborda horizontalmente`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, "la página entera no debe desplazarse de lado").toBeLessThanOrEqual(0);
    });
  }

  test.describe("solicitante", () => {
    test.use({ storageState: storageStateOf("requester") });

    for (const path of ["/tablero", "/tickets"]) {
      test(`${path} no desborda horizontalmente`, async ({ page }) => {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, "la página entera no debe desplazarse de lado").toBeLessThanOrEqual(0);
      });
    }
  });

  test("la ficha con ¿reparar o reemplazar? no desborda horizontalmente", async ({ page }) => {
    await mockMaintenanceAi(page);
    await page.goto("/activos");
    await page.getByRole("textbox", { name: "Buscar activos" }).fill("multifuncional");
    await page.getByRole("link", { name: "Impresora multifuncional de Ventas" }).click();
    await page.getByRole("button", { name: "Evaluar con IA" }).click();
    await expect(page.getByRole("list", { name: "Por qué es candidato" })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "la página entera no debe desplazarse de lado").toBeLessThanOrEqual(0);
  });
});
