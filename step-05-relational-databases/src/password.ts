// Password hashing for email-and-password sign-in.
//
// Why not Better Auth's default (scrypt in JavaScript)? It is deliberately
// slow on the CPU, and a Worker on the free plan gets only 10 ms of CPU per
// request, so sign-in can be cut off. PBKDF2 here runs in the runtime's
// native Web Crypto code instead, which is far cheaper in Worker CPU time.
//
// 100,000 iterations is the most Cloudflare's Web Crypto allows for PBKDF2.
// It is below OWASP's current advice for PBKDF2-SHA256 (600,000), which is a
// trade-off we accept for the bootcamp. The iteration count is stored in each
// hash, so it can be raised later without breaking existing passwords.

const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BITS = 256;

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, KEY_BITS);
  return new Uint8Array(bits);
}

// Stored as "pbkdf2-sha256$<iterations>$<salt>$<hash>".
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, ITERATIONS);
  return `pbkdf2-sha256$${ITERATIONS}$${toB64(salt)}$${toB64(hash)}`;
}

export async function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  const [scheme, iterText, saltText, expectedText] = hash.split("$");
  const iterations = Number(iterText);
  if (scheme !== "pbkdf2-sha256" || !Number.isInteger(iterations) || !saltText || !expectedText) return false;
  const actual = await derive(password, fromB64(saltText), iterations);
  const expected = fromB64(expectedText);
  // Compare in constant time, so the time taken doesn't hint at how many
  // bytes matched.
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
  return diff === 0;
}
