import type {
  EngineFrameStart,
  FetchRequest,
  HostMessage,
  HostReply,
} from "./engineFrameProtocol";

declare global {
  var mokshaEngineHost:
    | { url: string; load(url: string): Promise<unknown> }
    | undefined;
}

const NO_BODY = [101, 204, 205, 304];

interface Pending {
  resolve(reply: HostReply): void;
  reject(error: unknown): void;
  body?: ReadableStreamDefaultController<Uint8Array>;
}

function connectHost(port: MessagePort) {
  const pending = new Map<number, Pending>();
  let lastId = 0;
  port.onmessage = ({ data }: MessageEvent<HostReply>) => {
    const request = pending.get(data.id);
    if (!request) return;
    if ("response" in data) request.resolve(data);
    else if ("chunk" in data) {
      request.body?.enqueue(data.chunk);
    } else if ("error" in data) fail(data.id, new TypeError(data.error));
    else {
      pending.delete(data.id);
      if ("end" in data) request.body?.close();
      else request.resolve(data);
    }
  };
  const post = (message: HostMessage) => port.postMessage(message);
  const fail = (id: number, error: unknown) => {
    const request = pending.get(id);
    pending.delete(id);
    request?.reject(error);
    request?.body?.error(error);
  };
  const abort = (id: number, reason: unknown) => {
    if (!pending.has(id)) return;
    post({ abort: id });
    fail(id, reason);
  };
  const ask = (
    request: { fetch: FetchRequest } | { sha256: BufferSource },
    signal?: AbortSignal,
  ) =>
    new Promise<HostReply>((resolve, reject) => {
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      signal?.addEventListener("abort", () => abort(id, signal.reason));
      post({ id, ...request });
    });
  const bodyOf = (id: number) =>
    new ReadableStream<Uint8Array>(
      {
        start(controller) {
          const request = pending.get(id);
          if (request) request.body = controller;
        },
        pull: () => post({ ack: id }),
        cancel: () => {
          pending.delete(id);
          post({ abort: id });
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 4 * 1024 * 1024 }),
    );

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    request.signal.throwIfAborted();
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? null
        : await request.arrayBuffer();
    request.signal.throwIfAborted();
    const reply = await ask(
      {
        fetch: {
          url: request.url,
          method: request.method,
          headers: [...request.headers],
          body,
          cache: request.cache,
          redirect: request.redirect,
        },
      },
      request.signal,
    );
    if (!("response" in reply)) throw new TypeError("Invalid fetch reply");
    const { url, status, statusText, headers } = reply.response;
    const response = new Response(
      NO_BODY.includes(status) ? null : bodyOf(reply.id),
      { status, statusText, headers },
    );
    return Object.defineProperty(response, "url", { value: url });
  };

  Object.defineProperty(crypto, "subtle", {
    value: {
      async digest(algorithm: string, data: BufferSource) {
        if (algorithm !== "SHA-256") throw new Error(`No ${algorithm} here`);
        const reply = await ask({ sha256: data });
        if (!("digest" in reply)) throw new Error("Invalid digest reply");
        return reply.digest;
      },
    },
  });
}

self.addEventListener(
  "message",
  (event: MessageEvent<EngineFrameStart>) => {
    event.stopImmediatePropagation();
    connectHost(event.ports[0]);
    const load = async (url: string) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Could not load ${url}`);
      const source = new Blob([await response.text()], {
        type: "text/javascript",
      });
      return import(URL.createObjectURL(source));
    };
    const url = event.data.workerUrl;
    globalThis.mokshaEngineHost = { url, load };
    void load(url).catch((error: unknown) =>
      setTimeout(() => {
        throw error;
      }),
    );
  },
  { once: true },
);
