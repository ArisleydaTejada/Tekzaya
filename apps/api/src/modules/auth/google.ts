import { OAuth2Client } from "google-auth-library";
import { env } from "../../config/env";
import { AppError } from "../../middleware/errors";

export interface GoogleIdentity {
  email?: string;
  name?: string;
  sub?: string;
}

type Verifier = (credential: string) => Promise<GoogleIdentity | null>;

const realVerifier: Verifier = async (credential) => {
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID);
  try {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: env.GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    return payload ? { email: payload.email, name: payload.name, sub: payload.sub } : null;
  } catch {
    throw new AppError(401, "invalid_credentials", "Google no pudo confirmar tu identidad");
  }
};

let verifier: Verifier = realVerifier;

/** Comprueba la credencial que devuelve Google Identity Services en el navegador. */
export function verifyGoogleCredential(credential: string): Promise<GoogleIdentity | null> {
  return verifier(credential);
}

/** Solo para las pruebas: Google no se puede llamar desde la suite. */
export function setGoogleVerifier(next: Verifier | null): void {
  if (env.NODE_ENV !== "test") throw new Error("setGoogleVerifier solo existe en las pruebas");
  verifier = next ?? realVerifier;
}

/** Hay con qué verificar: la clave del servidor o, en las pruebas, un verificador falso. */
export function isGoogleAvailable(): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID) || verifier !== realVerifier;
}
