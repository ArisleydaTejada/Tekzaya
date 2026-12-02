import mongoose from "mongoose";
import { env } from "../config/env";
import { clearDemoHistory, generateDemoHistory } from "./history";

/**
 * `npm run platform:history [-- --clear]`: las empresas de ejemplo con 12 meses
 * de historia para las gráficas de la consola (plan SaaS §7.7).
 */
await mongoose.connect(env.MONGODB_URI);
if (process.argv.includes("--clear")) {
  console.log(`Empresas de ejemplo borradas: ${await clearDemoHistory()}`);
} else {
  const result = await generateDemoHistory();
  console.log(`Historial generado: ${result.tenants} empresas y ${result.events} eventos de suscripción.`);
}
await mongoose.disconnect();
