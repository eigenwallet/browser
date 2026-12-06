import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endpointUrls,
  probeEndpoint,
} from "./endpoints";

describe("endpointUrls", () => {
  it("takes one trimmed URL per line and drops blank lines", () => {
    expect(
      endpointUrls(" https://a.example/api \r\n\n  \nhttp://b.example \n"),
    ).toEqual(["https://a.example/api", "http://b.example"]);
  });
});

describe("probeEndpoint", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names a Monero node answer that is not JSON as not a height", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html></html>", { status: 200 })),
    );

    await expect(
      probeEndpoint("monero-node", "http://node.example"),
    ).rejects.toThrow("The answer was not a height");
  });
});
