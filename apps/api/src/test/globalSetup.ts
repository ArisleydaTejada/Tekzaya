import mongoose from "mongoose";

/** La misma base que fija `vitest.config.ts` para las pruebas. */
const TEST_URI = "mongodb://localhost:27017/tekzaya_test";

/**
 * Corre una vez antes de toda la suite. Borra la base de pruebas para que sus
 * índices sean siempre los del código: un índice único viejo (como el del correo
 * antes de la multiempresa) haría fallar pruebas que el código ya permite.
 */
export default async function setup(): Promise<void> {
  await mongoose.connect(TEST_URI);
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
