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

interface Watch {
  kind: EndpointKind;
  url: string;
  count: number;
  timer?: ReturnType<typeof setTimeout>;
}
const watched = new Map<string, Watch>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function schedule(key: string) {
  const watch = watched.get(key);
  if (watch === undefined || asking.has(key)) return;
  clearTimeout(watch.timer);
  if (document.visibilityState === "hidden") return;
  const at = answeredAt.get(key);
  const wait = at == null ? 0 : at + ENDPOINT_PROBE_MAX_AGE_MS - Date.now();
  if (wait > 0) {
    watch.timer = setTimeout(() => schedule(key), wait);
    return;
  }
  ask(key, watch.kind, watch.url);
}

function ask(key: string, kind: EndpointKind, url: string) {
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

function record(key: string, probe: EndpointProbe) {
  answeredAt.set(key, Date.now());
  asking.delete(key);
  if (!sameProbe(answers[key], probe)) {
    answers = { ...answers, [key]: probe };
    listeners.forEach((listener) => listener());
  }
  schedule(key);
}

function sameProbe(known: EndpointProbe | undefined, probe: EndpointProbe) {
  if (known?.type === "unreachable" && probe.type === "unreachable")
    return known.error === probe.error;
  return known?.type === probe.type;
}

function scheduleAll() {
  for (const key of watched.keys()) schedule(key);
}

function watch(kind: EndpointKind, url: string) {
  const key = endpointProbeKey(kind, url);
  const known = watched.get(key);
  if (known !== undefined) {
    known.count += 1;
    return;
  }
  if (watched.size === 0)
    document.addEventListener("visibilitychange", scheduleAll);
  watched.set(key, { kind, url, count: 1 });
  schedule(key);
}

function unwatch(kind: EndpointKind, url: string) {
  const key = endpointProbeKey(kind, url);
  const known = watched.get(key);
  if (known === undefined) throw new Error(`${key} is not watched`);
  known.count -= 1;
  if (known.count > 0) return;
  clearTimeout(known.timer);
  watched.delete(key);
  if (watched.size === 0)
    document.removeEventListener("visibilitychange", scheduleAll);
}

export function askNow(kind: EndpointKind, value: string) {
  const urls = [...new Set(endpointUrls(value))].filter(
    (url) => !asking.has(endpointProbeKey(kind, url)),
  );
  if (urls.length === 0) return;
  const rest = { ...answers };
  for (const url of urls) {
    const key = endpointProbeKey(kind, url);
    delete rest[key];
    answeredAt.delete(key);
    clearTimeout(watched.get(key)?.timer);
  }
  answers = rest;
  listeners.forEach((listener) => listener());
  for (const url of urls) ask(endpointProbeKey(kind, url), kind, url);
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
  const urls = endpointUrls(value).join("\n");

  useEffect(() => {
    if (urls === "") return;
    const watching: string[] = [];
    const timer = setTimeout(() => {
      for (const url of urls.split("\n")) {
        watch(kind, url);
        watching.push(url);
      }
    }, ENDPOINT_PROBE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      for (const url of watching) unwatch(kind, url);
    };
  }, [kind, urls]);

  return probes;
}
