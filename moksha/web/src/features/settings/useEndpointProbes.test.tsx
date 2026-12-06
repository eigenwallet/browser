// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/endpoints", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/endpoints")>()),
  probeEndpoint: vi.fn(async () => {}),
}));

const URLS = "https://one.example\nhttps://two.example";
let visibility: DocumentVisibilityState;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function load() {
  const { useEndpointProbes, askNow, ENDPOINT_PROBE_MAX_AGE_MS } =
    await import("./useEndpointProbes");
  const { probeEndpoint } = await import("@/shared/lib/endpoints");
  const renders = vi.fn();
  function Probes({ value }: { value: string }) {
    const probes = useEndpointProbes("esplora", value);
    renders();
    return <output>{Object.keys(probes).length}</output>;
  }
  return {
    Probes,
    askNow,
    renders,
    probe: vi.mocked(probeEndpoint),
    maxAge: ENDPOINT_PROBE_MAX_AGE_MS,
  };
}

async function show(node: React.ReactNode) {
  await act(async () => root.render(node));
}

async function wait(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

it("asks each URL once when two components show it", async () => {
  const { Probes, probe } = await load();
  let finish!: () => void;
  probe.mockReturnValue(new Promise<void>((done) => (finish = done)));
  await show(<Probes value={URLS} />);
  await wait(1_000);
  expect(probe).toHaveBeenCalledTimes(2);
  await show(
    <>
      <Probes value={URLS} />
      <Probes value={URLS} />
    </>,
  );
  await wait(1_000);
  await act(async () => finish());
  await wait(1_000);
  expect(probe.mock.calls.map(([, url]) => url)).toEqual([
    "https://one.example",
    "https://two.example",
  ]);
});

it("asks again on its own schedule, not when a component renders", async () => {
  const { Probes, renders, probe, maxAge } = await load();
  await show(<Probes value={URLS} />);
  await wait(1_000);
  expect(probe).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + maxAge);
  await show(<Probes value={URLS} />);
  await wait(1_000);
  expect(probe).toHaveBeenCalledTimes(2);
  const shown = renders.mock.calls.length;
  await wait(maxAge);
  expect(probe).toHaveBeenCalledTimes(4);
  expect(renders).toHaveBeenCalledTimes(shown);
  await act(async () => root.unmount());
  await wait(maxAge * 2);
  expect(probe).toHaveBeenCalledTimes(4);
  root = createRoot(document.createElement("div"));
});

it("asks nothing while the page is hidden and catches up once when it shows", async () => {
  const { Probes, probe, maxAge } = await load();
  visibility = "hidden";
  await show(<Probes value={URLS} />);
  await wait(maxAge * 3);
  expect(probe).not.toHaveBeenCalled();
  visibility = "visible";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await wait(0);
  expect(probe).toHaveBeenCalledTimes(2);
  visibility = "hidden";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  visibility = "visible";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(probe).toHaveBeenCalledTimes(2);
});

it("keeps asking while any component shows a URL, in either unmount order", async () => {
  const { Probes, probe, maxAge } = await load();
  const other = createRoot(document.createElement("div"));
  await show(<Probes value={URLS} />);
  await act(async () => other.render(<Probes value={URLS} />));
  await wait(1_000);
  expect(probe).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
  await wait(maxAge);
  expect(probe).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(2);
  await act(async () => other.unmount());
  expect(vi.getTimerCount()).toBe(0);
  await wait(maxAge * 2);
  expect(probe).toHaveBeenCalledTimes(4);
  root = createRoot(document.createElement("div"));
});

it("keeps one timer per URL under StrictMode and after a remount", async () => {
  const { Probes } = await load();
  await show(
    <StrictMode>
      <Probes value={URLS} />
    </StrictMode>,
  );
  await wait(1_000);
  expect(vi.getTimerCount()).toBe(2);
  await show(null);
  await show(<Probes value={URLS} />);
  await wait(1_000);
  expect(vi.getTimerCount()).toBe(2);
});

it("keeps no timer while the page is hidden", async () => {
  const { Probes, probe, maxAge } = await load();
  await show(<Probes value={URLS} />);
  await wait(1_000);
  expect(vi.getTimerCount()).toBe(2);
  visibility = "hidden";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(vi.getTimerCount()).toBe(0);
  vi.setSystemTime(Date.now() + maxAge);
  visibility = "visible";
  let finish!: () => void;
  probe.mockReturnValue(new Promise<void>((done) => (finish = done)));
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(probe).toHaveBeenCalledTimes(4);
  visibility = "hidden";
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => finish());
  expect(vi.getTimerCount()).toBe(0);
});

it("removes its listener with the last component", async () => {
  const add = vi.spyOn(document, "addEventListener");
  const remove = vi.spyOn(document, "removeEventListener");
  const { Probes } = await load();
  await show(
    <>
      <Probes value={URLS} />
      <Probes value={URLS} />
    </>,
  );
  await wait(1_000);
  const listeners = (spy: typeof add) =>
    spy.mock.calls.filter(([type]) => type === "visibilitychange");
  expect(listeners(add)).toHaveLength(1);
  await show(<Probes value={URLS} />);
  expect(listeners(remove)).toHaveLength(0);
  await show(null);
  expect(listeners(remove)).toEqual(listeners(add));
});

it("schedules nothing when an answer arrives after the last unmount", async () => {
  const { Probes, probe, maxAge } = await load();
  let finish!: () => void;
  probe.mockReturnValue(new Promise<void>((done) => (finish = done)));
  await show(<Probes value={URLS} />);
  await wait(1_000);
  await show(null);
  await act(async () => finish());
  expect(vi.getTimerCount()).toBe(0);
  await wait(maxAge * 2);
  expect(probe).toHaveBeenCalledTimes(2);
});

it("asks every shown URL again at once, and keeps its schedule from that answer", async () => {
  const { Probes, askNow, probe, maxAge } = await load();
  const output = document.createElement("div");
  root = createRoot(output);
  await show(<Probes value={URLS} />);
  await wait(1_000);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(output.textContent).toBe("2");

  let finish!: () => void;
  probe.mockReturnValue(new Promise<void>((done) => (finish = done)));
  await act(async () => askNow("esplora", URLS));
  expect(probe).toHaveBeenCalledTimes(4);
  expect(output.textContent).toBe("0");
  await act(async () => askNow("esplora", URLS));
  expect(probe).toHaveBeenCalledTimes(4);
  await act(async () => finish());
  expect(output.textContent).toBe("2");
  await wait(maxAge - 1);
  expect(probe).toHaveBeenCalledTimes(4);
  await wait(1);
  expect(probe).toHaveBeenCalledTimes(6);
});

it("asks a URL added during the debounce at once, and keeps its schedule from that answer", async () => {
  const { Probes, askNow, probe, maxAge } = await load();
  await show(<Probes value="https://one.example" />);
  await wait(1_000);
  await show(<Probes value={URLS} />);
  await act(async () => askNow("esplora", URLS));
  expect(probe.mock.calls.map(([, url]) => url)).toEqual([
    "https://one.example",
    "https://one.example",
    "https://two.example",
  ]);
  await wait(1_000);
  expect(probe).toHaveBeenCalledTimes(3);
  await wait(maxAge);
  expect(probe).toHaveBeenCalledTimes(5);
});

it("asks a URL that is twice in the list once", async () => {
  const { askNow, probe } = await load();
  await act(async () =>
    askNow("esplora", "https://one.example\nhttps://one.example"),
  );
  expect(probe).toHaveBeenCalledOnce();
});
