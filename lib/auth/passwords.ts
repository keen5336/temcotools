import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { AuthError, PASSWORD_MIN_LENGTH } from "./policy";

export function validatePassword(value: unknown, _username = ""): asserts value is string {
  void _username;
  if (typeof value !== "string" || [...value].length < PASSWORD_MIN_LENGTH || [...value].length > 256 || Buffer.byteLength(value) > 2048) {
    throw new AuthError(`Use a password of at least ${PASSWORD_MIN_LENGTH} characters.`);
  }
  if (/^(.)\1+$/u.test(value)) {
    throw new AuthError("Choose a password that isn't a single repeated character.");
  }
}
function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}
export async function hashPassword(password: string) {
  validatePassword(password);
  const salt = randomBytes(16), key = await derive(password, salt);
  return `scrypt-v1$${salt.toString("base64url")}$${key.toString("base64url")}`;
}
export async function verifyPassword(password: unknown, encoded?: string | null) {
  const valid = typeof password === "string" && Buffer.byteLength(password) <= 2048;
  const parts = /^scrypt-v1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{86})$/.exec(encoded || "");
  const key = await derive(valid ? password as string : "invalid-password-input", parts ? Buffer.from(parts[1], "base64url") : Buffer.alloc(16, 0x5a));
  return Boolean(valid && parts && timingSafeEqual(key, Buffer.from(parts[2], "base64url")));
}
