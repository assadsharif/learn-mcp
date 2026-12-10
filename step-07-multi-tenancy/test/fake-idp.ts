// A fake company identity provider (IdP) for the single sign-on tests
// (step 07, instruction 6). It answers the three OIDC requests the server
// makes itself: discovery, the token exchange and the signing keys. The
// browser's trip to the IdP's login page is skipped: a test says who "logged
// in" with `willLogIn`, then calls our callback with the code it gets.
//
// It replaces fetch for its own origin only, inside this test run; nothing
// leaves the machine. Its ID tokens are really signed (RS256), so the
// server's signature, issuer and audience checks all run for real.
import { vi } from "vitest";

export const IDP_ORIGIN = "https://idp.acme-sso.example"; // listed in SSO_IDP_ORIGINS by vitest.config.ts
export const IDP_CLIENT_ID = "stockroom-test-client";
export const IDP_CLIENT_SECRET = "fake-idp-secret-test-only";

type Person = { sub: string; email: string; name: string };

const b64url = (bytes: ArrayBuffer | Uint8Array | string) =>
  btoa(typeof bytes === "string" ? bytes : String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export type FakeIdp = {
  // The person the IdP will say logged in; returns the code to hand to our callback.
  willLogIn(person: Person): string;
  stop(): void;
};

export async function startFakeIdp(): Promise<FakeIdp> {
  const keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
  const codes = new Map<string, Person>();

  async function idToken(person: Person): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "fake-key-1" }));
    const payload = b64url(
      JSON.stringify({ iss: IDP_ORIGIN, aud: IDP_CLIENT_ID, sub: person.sub, email: person.email, name: person.name, iat: now, exp: now + 300 }),
    );
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(`${header}.${payload}`));
    return `${header}.${payload}.${b64url(signature)}`;
  }

  const realFetch = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const url = new URL(request.url);
    if (url.origin !== IDP_ORIGIN) return realFetch(input, init);

    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: IDP_ORIGIN,
        authorization_endpoint: `${IDP_ORIGIN}/authorize`,
        token_endpoint: `${IDP_ORIGIN}/token`,
        jwks_uri: `${IDP_ORIGIN}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    }
    if (url.pathname === "/jwks") {
      return json({ keys: [{ ...publicJwk, kid: "fake-key-1", alg: "RS256", use: "sig" }] });
    }
    if (url.pathname === "/token" && request.method === "POST") {
      // A real IdP checks the client's own credentials before anything else.
      const expected = `Basic ${btoa(`${encodeURIComponent(IDP_CLIENT_ID)}:${encodeURIComponent(IDP_CLIENT_SECRET)}`)}`;
      if (request.headers.get("authorization") !== expected) return json({ error: "invalid_client" }, 401);
      const code = new URLSearchParams(await request.text()).get("code") ?? "";
      const person = codes.get(code);
      codes.delete(code); // one use only
      if (!person) return json({ error: "invalid_grant" }, 400);
      return json({ access_token: `idp-access-${code}`, token_type: "Bearer", expires_in: 300, id_token: await idToken(person) });
    }
    return json({ error: "not_found" }, 404);
  });

  return {
    willLogIn(person) {
      const code = crypto.randomUUID();
      codes.set(code, person);
      return code;
    },
    stop() {
      spy.mockRestore();
    },
  };
}
