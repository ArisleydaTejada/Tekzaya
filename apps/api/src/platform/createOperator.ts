import { PLATFORM_ROLES, type PlatformRole } from "@tekzaya/shared";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { env } from "../config/env";
import { PlatformUser } from "../models/platform.models";

/**
 * La consola no tiene registro público (plan SaaS §8.1): el primer dueño se crea
 * aquí. Los demás operadores los crea el dueño desde la consola.
 *
 *   npm run platform:operator --workspace @tekzaya/api -- --email yo@tekzaya.com --name "Mi nombre"
 *
 * Sin `--password` se genera una y se imprime una sola vez. La verificación en
 * dos pasos se configura en el primer inicio de sesión.
 */

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    role: { type: "string", default: "owner" },
    password: { type: "string" },
  },
});

async function main(): Promise<void> {
  const email = values.email?.trim().toLowerCase();
  const name = values.name?.trim();
  const role = values.role as PlatformRole;
  if (!email || !name) throw new Error('Faltan --email y --name. Ejemplo: --email yo@tekzaya.com --name "Mi nombre"');
  if (!PLATFORM_ROLES.includes(role)) throw new Error(`Rol desconocido «${role}»: usa ${PLATFORM_ROLES.join(", ")}`);
  const password = values.password ?? randomBytes(12).toString("base64url");
  if (password.length < 12) throw new Error("La contraseña necesita al menos 12 caracteres");

  await mongoose.connect(env.MONGODB_URI);
  if (await PlatformUser.exists({ email })) throw new Error(`Ya existe un operador con ${email}`);
  await PlatformUser.create({ email, name, role, passwordHash: await bcrypt.hash(password, 12) });
  console.log(`Operador creado: ${name} <${email}> (${role})`);
  if (!values.password) console.log(`Contraseña: ${password}\nGuárdala ahora: no se vuelve a mostrar.`);
  console.log(`Entra en ${env.CONSOLE_ORIGIN} y configura la verificación en dos pasos con tu aplicación de códigos.`);
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await mongoose.disconnect();
  process.exit(1);
});
