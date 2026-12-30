// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineFrame } from "./engineFrameHost";
import type { EngineFrameStart, HostReply } from "./engineFrameProtocol";

let start: { data: EngineFrameStart; ports: MessagePort[] };

function openFrame() {
  const engine = new EngineFrame(new URL("chrome-extension://test/worker.js"));
  const frame = document.querySelector("iframe")!;
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(
    ((data: EngineFrameStart, _origin: string, ports: MessagePort[]) => {
      start = { data, ports };
    }) as never,
  );
  frame.dispatchEvent(new Event("load"));
  return engine;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("fails once when the engine process stops answering", async () => {
  const engine = openFrame();
  const failed = vi.fn();
  engine.addEventListener("error", failed);
  const [port] = start.ports;
  port.onmessage = () => port.postMessage({ pong: true });
  for (let i = 0; i < 20; i++) {
    vi.advanceTimersByTime(2_000);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  expect(failed).not.toHaveBeenCalled();
  port.onmessage = null;
  vi.advanceTimersByTime(60_000);
  expect(failed).toHaveBeenCalledOnce();
  engine.terminate();
  expect(document.querySelector("iframe")).toBeNull();
});

it("passes messages in both directions", async () => {
  const engine = openFrame();
  const [port] = start.ports;
  const received = new Promise((resolve) =>
    engine.addEventListener("message", (event) =>
      resolve((event as MessageEvent).data),
    ),
  );
  port.postMessage({ data: "event" });
  await expect(received).resolves.toBe("event");
  const sent = new Promise((resolve) => {
    port.onmessage = (event) => resolve(event.data);
  });
  engine.postMessage({ cmd: "x" });
  await expect(sent).resolves.toEqual({ data: { cmd: "x" } });
  engine.terminate();
});

it("answers the engine's requests and stops an aborted one", async () => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    signals.push(init.signal!);
    if (url.endsWith("/slow"))
      return new Promise((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    return Promise.resolve(new Response("tip", { status: 201 }));
  });
  const engine = openFrame();
  const host = start.ports[1];
  const replies: HostReply[] = [];
  host.onmessage = (event) => replies.push(event.data);
  const request = {
    method: "GET",
    headers: [],
    body: null,
    cache: "no-store",
    redirect: "follow",
  };
  host.postMessage({ id: 1, fetch: { ...request, url: "https://node/tip" } });
  await vi.waitFor(() => expect(replies).toHaveLength(2));
  host.postMessage({ ack: 1 });
  await vi.waitFor(() => expect(replies).toHaveLength(3));
  expect(replies).toMatchObject([
    { id: 1, response: { status: 201 } },
    { id: 1, chunk: new TextEncoder().encode("tip") },
    { id: 1, end: true },
  ]);
  host.postMessage({ id: 2, fetch: { ...request, url: "https://node/slow" } });
  host.postMessage({ abort: 2 });
  await vi.waitFor(() =>
    expect(replies[3]).toEqual({ id: 2, error: "aborted" }),
  );
  expect(signals[1].aborted).toBe(true);
  engine.terminate();
});

it("passes a body on piece by piece and stops it with the engine", async () => {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  let signal!: AbortSignal;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    signal = init.signal!;
    return new Response(
      new ReadableStream<Uint8Array>({ start: (controller) => void (body = controller) }),
    );
  });
  const engine = openFrame();
  const host = start.ports[1];
  const replies: HostReply[] = [];
  host.onmessage = (event) => replies.push(event.data);
  host.postMessage({ id: 1, fetch: { url: "https://node/blocks", method: "GET" } });
  await vi.waitFor(() => expect(replies).toHaveLength(1));
  for (let i = 0; i < 3; i++) body.enqueue(new Uint8Array(4));
  for (let i = 1; i <= 3; i++) {
    await vi.waitFor(() => expect(replies).toHaveLength(i + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replies).toHaveLength(i + 1);
    host.postMessage({ ack: 1 });
  }
  engine.terminate();
  expect(signal.aborted).toBe(true);
});
