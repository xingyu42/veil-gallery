import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SALT_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const HEX_RE = /^[0-9a-f]+$/i;

const DUMMY_PASSWORD_HASH =
  `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$000102030405060708090a0b0c0d0e0f$${"00".repeat(SCRYPT_KEYLEN)}`;

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

function parseScryptHash(storedHash: string): {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  expected: Buffer;
} | null {
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return null;
  }

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4] ?? "";
  const hashHex = parts[5] ?? "";

  if (
    !Number.isSafeInteger(N) ||
    N < 1024 ||
    N > 65536 ||
    (N & (N - 1)) !== 0 ||
    !Number.isSafeInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > 4
  ) {
    return null;
  }

  if (
    saltHex.length < 16 ||
    saltHex.length > 128 ||
    saltHex.length % 2 !== 0 ||
    !HEX_RE.test(saltHex) ||
    hashHex.length < 32 ||
    hashHex.length > 256 ||
    hashHex.length % 2 !== 0 ||
    !HEX_RE.test(hashHex)
  ) {
    return null;
  }

  return {
    N,
    r,
    p,
    salt: Buffer.from(saltHex, "hex"),
    expected: Buffer.from(hashHex, "hex"),
  };
}

/**
 * Hash a plaintext password using `crypto.scrypt` (`N=16384, r=8, p=1`)
 * and a 16-byte random salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/**
 * Verify a candidate password against a stored `scrypt$...` hash using `timingSafeEqual`.
 */
export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parsed = parseScryptHash(storedHash);
  if (!parsed) {
    return false;
  }

  const derived = await scryptAsync(
    password,
    parsed.salt,
    parsed.expected.length,
    {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: SCRYPT_MAXMEM,
    }
  );

  if (derived.length !== parsed.expected.length) {
    return false;
  }
  return timingSafeEqual(derived, parsed.expected);
}

/**
 * Verify a candidate password against `storedHash`, or execute a constant-work
 * dummy `scrypt` check when `storedHash` is absent/malformed to prevent timing enumeration.
 */
export async function verifyPasswordOrDummy(
  password: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  if (!storedHash || !parseScryptHash(storedHash)) {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return verifyPassword(password, storedHash);
}

/**
 * Generate a 256-bit cryptographically random opaque session token (`base64url`).
 */
export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Hash an opaque session token with SHA-256 hex for storage and Redis cache keys.
 */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Mask a verified email address for safe UI display (e.g. `ab***@qq.com`).
 */
export function formatEmailMasked(email: string | null | undefined): string | null {
  if (typeof email !== "string") return null;
  const trimmed = email.trim();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return null;
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (!local || !domain) return null;
  const prefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}
