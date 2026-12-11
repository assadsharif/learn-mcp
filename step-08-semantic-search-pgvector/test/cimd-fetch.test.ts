// Our Client ID Metadata Document fetcher (src/cimd-fetch.ts): it must refuse
// every redirect, because a client's metadata URL could redirect us somewhere
// it never named (for example a cloud metadata address), but it must let
// 304 Not Modified through, because Better Auth's CIMD plugin revalidates a
// cached document with If-None-Match.
//
// The network is replaced with a stub, so these tests never leave the machine.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

const CLIENT_ID = "https://client.example/oauth/client.json";

// Every fetch answers with this status (and, for 3xx, a Location header).
function stubNetwork(status: number) {
  const headers = status >= 300 && status < 400 && status !== 304 ? { location: "http://169.254.169.254/latest/meta-data/" } : undefined;
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(status === 304 ? null : "{}", { status, headers }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CIMD fetcher", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect and never follows it`, async () => {
      const network = stubNetwork(status);
      await expect(fetchClientMetadataResource(CLIENT_ID)).rejects.toThrow(`redirect (${status})`);
      // Exactly one request: the redirect target was never fetched.
      expect(network).toHaveBeenCalledTimes(1);
      expect(network.mock.calls[0]?.[1]?.redirect).toBe("manual");
    });
  }

  it("passes 304 Not Modified through, so a cached document can be revalidated", async () => {
    const network = stubNetwork(304);
    const response = await fetchClientMetadataResource(CLIENT_ID, { headers: { "if-none-match": '"v1"' } });
    expect(response.status).toBe(304);
    // The plugin's own headers still reach the network.
    expect(new Headers(network.mock.calls[0]?.[1]?.headers).get("if-none-match")).toBe('"v1"');
  });

  it("passes 200 through", async () => {
    stubNetwork(200);
    expect((await fetchClientMetadataResource(CLIENT_ID)).status).toBe(200);
  });

  it("refuses a plain-http client ID without making a request", async () => {
    const network = stubNetwork(200);
    await expect(fetchClientMetadataResource("http://client.example/client.json")).rejects.toThrow("HTTPS");
    expect(network).not.toHaveBeenCalled();
  });
});
