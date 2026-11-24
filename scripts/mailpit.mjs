// Arranca Mailpit para `npm run dev` si está descargado en apps/utils (ver README,
// «Correo (Mailpit)»). Sin él, la API imprime los correos en su consola.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const utils = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "utils");
const exe = process.platform === "win32" ? "mailpit.exe" : "mailpit";
const binary = [join(utils, exe), join(utils, "mailpit", exe)].find((path) => existsSync(path));

/** Si algo ya escucha en el puerto SMTP, Mailpit ya está corriendo (o Docker). */
function portInUse(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

if (!binary) {
  console.log("Mailpit no está en apps/utils: los correos se imprimen en la consola de la API (ver README).");
} else if (await portInUse(1025)) {
  console.log("Mailpit ya estaba corriendo: bandeja en http://localhost:8025");
} else {
  const child = spawn(binary, ["--quiet"], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill());
  console.log("Mailpit escuchando: bandeja en http://localhost:8025");
}
