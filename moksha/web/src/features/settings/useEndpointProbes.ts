import { useEffect, useSyncExternalStore } from "react";
import {
  ENDPOINT_PROBE_DEBOUNCE_MS,
  type EndpointKind,
  type EndpointProbe,
  endpointProbeKey,
  endpointUrls,
  probeEndpoint,
} from "@/shared/lib/endpoints";

export const ENDPOINT_PROBE_MAX_AGE_MS = 60_000;

let answers: Record<string, EndpointProbe> = {};
const answeredAt = new Map<string, number>();
const asking = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function record(key: string, probe: EndpointProbe) {
  answers = { ...answers, [key]: probe };
  answeredAt.set(key, Date.now());
  asking.delete(key);
  listeners.forEach((listener) => listener());
}

function due(key: string): boolean {
  if (asking.has(key)) return false;
  const at = answeredAt.get(key);
  return at == null || Date.now() - at > ENDPOINT_PROBE_MAX_AGE_MS;
}

function ask(kind: EndpointKind, url: string) {
  const key = endpointProbeKey(kind, url);
  if (!due(key)) return;
  asking.add(key);
  probeEndpoint(kind, url).then(
    () => record(key, { type: "reachable" }),
    (error: unknown) =>
      record(key, {
        type: "unreachable",
        error: error instanceof Error ? error.message : String(error),
      }),
  );
}

export function useEndpointProbes(
  kind: EndpointKind,
  value: string,
): Record<string, EndpointProbe> {
  const probes = useSyncExternalStore(
    subscribe,
    () => answers,
    () => answers,
  );
  const unasked = endpointUrls(value)
    .filter((url) => due(endpointProbeKey(kind, url)))
    .join("\n");

  useEffect(() => {
    if (unasked === "") return;
    const timer = setTimeout(() => {
      for (const url of unasked.split("\n")) ask(kind, url);
    }, ENDPOINT_PROBE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [kind, unasked]);

  return probes;
}
