// Resumen para `npm run dev`: dónde está cada aplicación y con qué cuentas se
// entra. Las cuentas son las de la semilla (`npm run seed`, apps/api/src/seed).
import { setTimeout as wait } from "node:timers/promises";

const bold = (text) => `\x1b[1m${text}\x1b[22m`;
const dim = (text) => `\x1b[2m${text}\x1b[22m`;
const cyan = (text) => `\x1b[36m${text}\x1b[39m`;

const PASSWORD = "Tekzaya2026!";

const sections = [
  [
    "Aplicaciones",
    [
      ["Landing", "http://localhost:4321"],
      ["App · Tekzaya (Empresa)", "http://localhost:5173"],
      ["App · Riot Games (Profesional)", "http://riot.localhost:5173"],
      ["App · Epic Games (Básico)", "http://epic.localhost:5173"],
      ["App · Beta Industrial (Básico, en prueba)", "http://beta.localhost:5173"],
      ["Consola de plataforma", "http://localhost:5175"],
      ["API", "http://localhost:4000/api/v1"],
      ["Correo (Mailpit)", "http://localhost:8025"],
    ],
  ],
  [
    `Cuentas de la app (contraseña ${PASSWORD})`,
    [
      ["Administradora", "arisleyda.tejada@tekzaya.com"],
      ["Supervisor de IT", "daury.guzman@tekzaya.com"],
      ["Técnico de IT", "luis.fernandez@tekzaya.com"],
      ["Solicitante", "lucia.herrera@tekzaya.com"],
      ["En las otras, las mismas con", "@riot.com · @epicgames.com · @beta.com"],
    ],
  ],
  [
    "Consola",
    [
      ["Correo y contraseña", `consola@tekzaya.com · ${PASSWORD}`],
      ["Clave TOTP (app de códigos)", "JBSWY3DPEHPK3PXPTEKZAYADEMOCONSO"],
    ],
  ],
];

// Que salga después de los primeros mensajes de Vite y Astro, no enterrado entre ellos.
await wait(Number(process.env.DEV_INFO_DELAY_MS ?? 8000));

const width = Math.max(...sections.flatMap(([, rows]) => rows.map(([label]) => label.length)));
const lines = ["", bold("Tekzaya en desarrollo")];
for (const [title, rows] of sections) {
  lines.push("", bold(title));
  for (const [label, value] of rows) lines.push(`  ${dim(label.padEnd(width))}  ${cyan(value)}`);
}
lines.push("", dim("¿Sin datos? Ejecuta npm run seed (borra y vuelve a sembrar la base de desarrollo)."), "");
console.log(lines.join("\n"));
