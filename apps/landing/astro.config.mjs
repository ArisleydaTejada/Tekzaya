// @ts-check
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { loadEnv } from "vite";

// Un solo .env en la raíz del monorepo, como la API: también para la landing.
const ROOT = new URL("../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const env = { ...loadEnv(process.env.NODE_ENV ?? "development", ROOT, "PUBLIC_"), ...process.env };

/**
 * Landing de Tekzaya (plan SaaS F6): HTML estático, rápido y con buen SEO.
 * `PUBLIC_SITE_URL` es la dirección pública (tekzaya.com en producción); con
 * ella salen las URL absolutas de Open Graph, el sitemap y el canonical.
 */
export default defineConfig({
  site: env.PUBLIC_SITE_URL || "http://localhost:4321",
  server: { port: Number(process.env.LANDING_PORT ?? 4321) },
  vite: { plugins: [tailwindcss()], envDir: ROOT },
  trailingSlash: "never",
  // La barra de desarrollo de Astro tapa la página en las capturas y en los E2E.
  devToolbar: { enabled: false },
  build: { format: "file" },
});
