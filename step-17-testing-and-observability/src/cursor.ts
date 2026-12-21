// Page handles (cursors) bound to the company and person they were made for
// (step 07, instruction 7; book lesson 19.10, rule 4).
//
// A cursor is "<position>.<signature>". The position is list_orders' own
// opaque text (src/sales.ts). The signature is an HMAC over the position AND
// the company AND the user, keyed with the server's secret, so:
//   - a cursor someone edited or invented is refused, and
//   - a cursor from one company (or person) is refused for any other, even
//     though row-level security would already show them nothing.
// Nothing about the company is readable in the cursor itself: the signature
// is a hash, not the IDs.
import { env } from "cloudflare:workers";

type Scope = { orgId: string; userId: string };

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// Step 17: cursors have their own secret, CURSOR_SECRET (ARCHITECTURE.md,
// rule C), so a leak or rotation of Better Auth's secret never touches them.
// Rotating it makes every open cursor invalid: the model just asks for page
// one again. It fails closed: no key, or a short one, and nothing is signed.
export const MIN_CURSOR_SECRET_LENGTH = 32;

// The key is derived for this one purpose, so a cursor signature can never
// be mistaken for any other value signed with the same secret.
let key: Promise<CryptoKey> | undefined;
function cursorKey(): Promise<CryptoKey> {
  const secret = env.CURSOR_SECRET;
  if (typeof secret !== "string" || secret.length < MIN_CURSOR_SECRET_LENGTH) {
    throw new Error(`CURSOR_SECRET is missing or shorter than ${MIN_CURSOR_SECRET_LENGTH} characters, so no page cursor can be made or checked.`);
  }
  key ??= crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`list_orders cursor v1:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return key;
}

// Tool, company and user each on their own line: none of them can contain a
// newline, so no two different scopes produce the same message.
const message = (scope: Scope, position: string) => new TextEncoder().encode(`list_orders\n${scope.orgId}\n${scope.userId}\n${position}`);

export async function sealCursor(scope: Scope, position: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await cursorKey(), message(scope, position));
  return `${position}.${b64url(signature)}`;
}

// The position inside a sealed cursor, or null if it wasn't made by this
// server for this company and person.
export async function openCursor(scope: Scope, sealed: string): Promise<string | null> {
  const dot = sealed.lastIndexOf(".");
  if (dot <= 0) return null;
  const position = sealed.slice(0, dot);
  let signature: Uint8Array;
  try {
    signature = fromB64url(sealed.slice(dot + 1));
  } catch {
    return null;
  }
  // crypto.subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify("HMAC", await cursorKey(), signature, message(scope, position));
  return ok ? position : null;
}
