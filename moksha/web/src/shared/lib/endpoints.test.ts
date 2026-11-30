import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endpointLineProbes,
  endpointProbeKey,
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

describe("endpointLineProbes", () => {
  it("lines the probes up with the text as typed", () => {
    const probes = {
      [endpointProbeKey("esplora", "https://up.example")]: {
        type: "reachable" as const,
      },
      [endpointProbeKey("esplora", "https://down.example")]: {
        type: "unreachable" as const,
        error: "HTTP 503",
      },
      [endpointProbeKey("monero-node", "https://new.example")]: {
        type: "reachable" as const,
      },
    };

    expect(
      endpointLineProbes(
        "esplora",
        "https://up.example\n\n  https://down.example \nhttps://new.example",
        probes,
      ),
    ).toEqual([
      { type: "reachable" },
      null,
      { type: "unreachable", error: "HTTP 503" },
      { type: "checking" },
    ]);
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
