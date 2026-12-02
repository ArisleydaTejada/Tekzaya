import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Códigos de un solo uso por tiempo (TOTP, RFC 6238): los que da Google
 * Authenticator, Microsoft Authenticator o 1Password. Seis dígitos cada 30 s,
 * HMAC-SHA1. Escrito aquí para no sumar una dependencia por cuarenta líneas.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_STEP_SECONDS = 30;

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new Error("Secreto TOTP inválido");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** 20 bytes aleatorios: lo que recomienda el RFC para SHA-1. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function stepAt(time: number): number {
  return Math.floor(time / 1000 / TOTP_STEP_SECONDS);
}

export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

/**
 * El paso en que el código es válido, o `null`. Acepta un paso antes y otro
 * después: el reloj del teléfono rara vez está en hora exacta.
 */
export function verifyTotp(secret: string, code: string, time = Date.now()): number | null {
  const now = stepAt(time);
  for (const step of [now, now - 1, now + 1]) {
    const expected = Buffer.from(totpCode(secret, step));
    const given = Buffer.from(code.padStart(6, "0").slice(-6));
    if (expected.length === given.length && timingSafeEqual(expected, given)) return step;
  }
  return null;
}

/** Lo que entiende la cámara de cualquier aplicación de códigos. */
export function otpauthUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Tekzaya Consola:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent("Tekzaya Consola")}&algorithm=SHA1&digits=6&period=30`;
}
