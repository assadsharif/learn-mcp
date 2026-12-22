// Sending webhook POSTs for the Events extension (step 15), and checking the
// address first.
//
// A client that subscribes by webhook gives us a URL, and from then on our
// server sends requests to it. Without checks, that URL could point at
// something only our server can reach: localhost, an address on a private
// network, or a cloud metadata address such as 169.254.169.254 (an attack
// called SSRF, server-side request forgery). Cloudflare blocks much of this
// itself, but the step asks us not to rely on that, so EVERY request (the
// endpoint check at subscribe time and every event after it) passes:
//
//   1. https only (no http, no other scheme), standard port, no user:password@
//   2. the host is not localhost or a local-only name (.local, .internal...)
//   3. the host is not a private, local or reserved IP address, written
//      directly or reached through DNS: we look the name up ourselves and
//      refuse if ANY address it gives is one of those
//   4. redirects are NOT followed: a 3xx counts as a failed delivery, so a
//      public URL can't bounce us to a private one
//   5. a time limit, so a slow receiver can't hold the delivery open
//
// The SDK signs each POST (Standard Webhooks: webhook-id, webhook-timestamp,
// webhook-signature, an HMAC-SHA256 with the secret the client gave at
// subscribe time), so the receiver can prove it came from us. This file only
// sends what the SDK built.
import type { WebhookSendOutcome, WebhookSender } from "@modelcontextprotocol/server/ext/events";

export const WEBHOOK_TIMEOUT_MS = 10_000;

// Looks a host name up and returns every address it has. Replaceable in
// tests, which must not reach the network.
export type Resolver = (host: string) => Promise<string[]>;

// DNS over HTTPS, so the Worker can look a name up (it has no DNS API of its
// own). Both A (IPv4) and AAAA (IPv6) answers are checked.
export const dohResolver: Resolver = async (host) => {
  const out: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`DNS lookup failed (${res.status})`);
    const json = (await res.json()) as { Answer?: { type: number; data: string }[] };
    for (const a of json.Answer ?? []) if (a.type === 1 || a.type === 28) out.push(a.data);
  }
  return out;
};

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/i;

// Why a URL may not be called, or null when it may.
export function urlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a valid URL";
  }
  if (url.protocol !== "https:") return "must use https";
  if (url.username || url.password) return "must not contain a user name or password";
  if (url.port && url.port !== "443") return "must use the standard https port";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(".") && !host.includes(":")) return "must use a public host name";
  if (LOCAL_NAMES.test(host)) return "must not be a local host name";
  if (isIp(host) && isPrivateIp(host)) return "must not be a private or local address";
  return null;
}

function isIp(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

// Private, local, shared, link-local, reserved and documentation ranges, IPv4
// and IPv6 (including IPv4 written inside IPv6). Anything we can't parse
// counts as private: refusing is the safe answer.
export function isPrivateIp(ip: string): boolean {
  const v4 = parseV4(ip);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // shared address space (carrier NAT)
      (a === 169 && b === 254) || // link-local, cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) || // IETF and documentation
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      (a === 198 && b === 51) || (a === 203 && b === 0) // documentation
    );
  }
  const h = ip.toLowerCase();
  if (!h.includes(":")) return true;
  const mapped = h.match(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return isPrivateIp(mapped[1]!);
  if (h === "::" || h === "::1") return true;
  const first = parseInt(h.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (first & 0xff00) === 0xff00 || // multicast
    h.startsWith("2001:db8") || // documentation
    h.startsWith("64:ff9b") // IPv4 translation
  );
}

function parseV4(ip: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return null;
  const parts = ip.split(".").map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

// Every check above, plus the DNS lookup. Null = safe to call.
export async function destinationProblem(raw: string, resolve: Resolver): Promise<string | null> {
  const problem = urlProblem(raw);
  if (problem) return problem;
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, "");
  if (isIp(host)) return null;
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    return "its host name could not be looked up";
  }
  if (addresses.length === 0) return "its host name has no address";
  if (addresses.some(isPrivateIp)) return "its host name points to a private or local address";
  return null;
}

// The WebhookSender the Events extension uses. It resolves rather than
// rejects, as the SDK asks: a refused address is a refused connection.
// `trusted` (an origin in trustedOrigins) is never set by this server, so
// every URL is checked.
export function safeWebhookSender(resolve: Resolver = dohResolver, doFetch: typeof fetch = fetch): WebhookSender {
  return async ({ url, headers, body, signal }): Promise<WebhookSendOutcome> => {
    const problem = await destinationProblem(url, resolve);
    if (problem) return { error: "connection_refused" };
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers,
        body,
        // Never follow a redirect: the 3xx itself is the answer, and it is
        // not a 2xx, so the delivery counts as failed.
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)]),
      });
      // Read at most a little of the answer: the SDK needs it only for the
      // endpoint check's challenge.
      const text = (await res.text()).slice(0, 4096);
      return { status: res.status, body: text };
    } catch (err) {
      return { error: err instanceof Error && err.name === "TimeoutError" ? "timeout" : "connection_refused" };
    }
  };
}
