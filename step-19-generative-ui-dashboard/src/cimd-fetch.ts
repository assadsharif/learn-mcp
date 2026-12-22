// The network transport the CIMD plugin uses to fetch a client's metadata
// document (for example https://chatgpt.com/oauth/client.json).
//
// A client ID is a URL chosen by whoever connects, so fetching it is a
// server-side request forgery risk: someone could point it at an internal
// address. Better Auth leaves this transport to us because the defences
// depend on the runtime:
//
// - Private and special-use addresses: a Worker's fetch() goes out through
//   Cloudflare's network and cannot reach private (RFC 1918), loopback or
//   link-local addresses, and DNS is resolved by Cloudflare once per request.
//   So the address checks and pinning that a Node server must do itself are
//   done by the platform here. The plugin also rejects such hosts in the URL.
// - Redirects: refused. We never follow them, and a 301, 302, 303, 307 or
//   308 throws below. 304 Not Modified is not a redirect and is passed
//   through, because the plugin revalidates its cache with If-None-Match.
// - Time: a slow server can't hold the sign-in open for long.

import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const TIMEOUT_MS = 5_000;

// 304 Not Modified is deliberately NOT here: it isn't a redirect, it answers
// the plugin's If-None-Match cache check.
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") {
    throw new Error(`Client metadata must be fetched over HTTPS, not ${url.protocol}`);
  }
  const response = await fetch(input, {
    ...init,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
  // Refuse a redirect here, so the rule is ours and is tested
  // (test/cimd-fetch.test.ts), instead of relying on the plugin to reject a
  // 3xx. A redirect could send us to an address the client ID never named.
  if (REDIRECT_STATUSES.has(response.status)) {
    throw new Error(`Client metadata at ${url.href} answered with a redirect (${response.status}); redirects are not followed.`);
  }
  // Everything else, including 304 Not Modified, goes back to the plugin.
  return response;
};
