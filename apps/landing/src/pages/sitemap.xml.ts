import type { APIRoute } from "astro";

/** `sitemap.xml` (§9.4), escrito a mano: son tres páginas y no justifican una dependencia. */
const PAGES = [
  { path: "/", priority: "1.0" },
  { path: "/terminos", priority: "0.3" },
  { path: "/privacidad", priority: "0.3" },
];

export const GET: APIRoute = ({ site }) => {
  const urls = PAGES.map(
    (page) => `  <url><loc>${new URL(page.path, site).href}</loc><priority>${page.priority}</priority></url>`,
  ).join("\n");

  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
};
