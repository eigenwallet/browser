export function endpointUrls(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((url) => url.trim())
    .filter(Boolean);
}

export function endpointLines(value: string): (string | null)[] {
  return value.split(/\r?\n/).map((line) => line.trim() || null);
}

export type EndpointKind = "esplora" | "monero-node";

export type EndpointProbe =
  | { type: "checking" }
  | { type: "reachable" }
  | { type: "unreachable"; error: string };

export function endpointProbeKey(kind: EndpointKind, url: string): string {
  return `${kind} ${url}`;
}

export const ENDPOINT_PROBE_DEBOUNCE_MS = 600;

export const ENDPOINT_PROBE_TIMEOUT_MS = 10_000;

export function endpointLineProbes(
  kind: EndpointKind,
  value: string,
  probes: Record<string, EndpointProbe>,
): (EndpointProbe | null)[] {
  return endpointLines(value).map((url) =>
    url == null
      ? null
      : (probes[endpointProbeKey(kind, url)] ?? { type: "checking" }),
  );
}

export function endpointReachability(
  kind: EndpointKind,
  value: string,
  probes: Record<string, EndpointProbe>,
): { reachable: number; total: number; checking: boolean } {
  const urls = endpointUrls(value);
  const answers = urls.map(
    (url) => probes[endpointProbeKey(kind, url)] ?? { type: "checking" },
  );
  return {
    reachable: answers.filter((a) => a.type === "reachable").length,
    total: urls.length,
    checking: answers.some((a) => a.type === "checking"),
  };
}

export async function probeEndpoint(
  kind: EndpointKind,
  url: string,
): Promise<void> {
  const base = new URL(url).toString().replace(/\/+$/, "");
  const signal = AbortSignal.timeout(ENDPOINT_PROBE_TIMEOUT_MS);

  switch (kind) {
    case "esplora": {
      const response = await fetch(`${base}/blocks/tip/height`, { signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const body = (await response.text()).trim();
      if (!/^\d+$/.test(body)) {
        throw new Error("The answer was not a block height");
      }
      return;
    }
    case "monero-node": {
      const response = await fetch(`${base}/get_height`, {
        method: "POST",
        body: "{}",
        signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const text = await response.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error("The answer was not a height");
      }
      if (
        typeof body !== "object" ||
        body == null ||
        typeof (body as { height?: unknown }).height !== "number"
      ) {
        throw new Error("The answer was not a height");
      }
      return;
    }
  }
}
