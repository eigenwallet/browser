import {
  ENGINE_FRAME_PAGE,
  type FetchRequest,
  type FetchResponse,
  type FrameMessage,
  type HostMessage,
  type HostReply,
} from "./engineFrameProtocol";
import { errorText } from "./protocol";

const PING_INTERVAL_MS = 2_000;
const MISSED_PINGS = 5;
const UNREAD_LIMIT_MS = 120_000;

async function proxiedFetch(
  { url, ...init }: FetchRequest,
  signal: AbortSignal,
  reply: (
    message: { response: FetchResponse } | { chunk: Uint8Array<ArrayBuffer> },
    transfer?: Transferable[],
  ) => void,
  taken: () => Promise<void>,
) {
  const response = await fetch(url, { ...init, signal });
  reply({
    response: {
      url: response.url,
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
    },
  });
  const reader = response.body?.getReader();
  for (;;) {
    const chunk = await reader?.read();
    if (chunk === undefined || chunk.done) return;
    const next = taken();
    reply({ chunk: chunk.value }, [chunk.value.buffer]);
    await next;
  }
}

interface Running {
  controller: AbortController;
  next?: () => void;
}

function serveHost(port: MessagePort) {
  const running = new Map<number, Running>();
  const reply = (message: HostReply, transfer: Transferable[] = []) =>
    port.postMessage(message, transfer);
  port.onmessage = async ({ data }: MessageEvent<HostMessage>) => {
    if ("ack" in data) {
      running.get(data.ack)?.next?.();
      return;
    }
    if ("abort" in data) {
      const request = running.get(data.abort);
      request?.controller.abort();
      request?.next?.();
      return;
    }
    const { id } = data;
    const controller = new AbortController();
    const request: Running = { controller };
    running.set(id, request);
    try {
      if ("fetch" in data) {
        await proxiedFetch(
          data.fetch,
          controller.signal,
          (part, transfer) => reply({ id, ...part }, transfer),
          () =>
            new Promise((resolve) => {
              const unread = setTimeout(() => {
                controller.abort();
                resolve();
              }, UNREAD_LIMIT_MS);
              request.next = () => {
                clearTimeout(unread);
                resolve();
              };
            }),
        );
        reply({ id, end: true });
      } else {
        const digest = await crypto.subtle.digest("SHA-256", data.sha256);
        reply({ id, digest }, [digest]);
      }
    } catch (error) {
      reply({ id, error: errorText(error) });
    } finally {
      running.delete(id);
    }
  };
  return () => {
    port.close();
    for (const { controller } of running.values()) controller.abort();
  };
}

export class EngineFrame extends EventTarget {
  private readonly frame = document.createElement("iframe");
  private readonly port: MessagePort;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private readonly closeHost: () => void;

  constructor(workerUrl: URL) {
    super();
    const messages = new MessageChannel();
    const host = new MessageChannel();
    this.port = messages.port1;
    this.closeHost = serveHost(host.port1);
    let loaded = false;
    let missed = 0;
    this.port.onmessage = ({ data }: MessageEvent<FrameMessage>) => {
      missed = 0;
      if ("data" in data)
        this.dispatchEvent(new MessageEvent("message", { data: data.data }));
      else if ("workerError" in data) this.fail(data.workerError);
      else if ("workerMessageError" in data)
        this.dispatchEvent(new MessageEvent("messageerror"));
    };
    this.heartbeat = setInterval(() => {
      if (missed++ >= MISSED_PINGS) {
        this.fail(
          loaded
            ? "The engine process stopped answering. It crashed or ran out of memory."
            : "The engine process did not start.",
        );
        return;
      }
      if (loaded) this.port.postMessage({ ping: true } satisfies FrameMessage);
    }, PING_INTERVAL_MS);
    this.frame.src = ENGINE_FRAME_PAGE;
    this.frame.addEventListener(
      "load",
      () => {
        loaded = true;
        missed = 0;
        this.frame.contentWindow?.postMessage({ workerUrl: workerUrl.href }, "*", [
          messages.port2,
          host.port2,
        ]);
      },
      { once: true },
    );
    document.body.append(this.frame);
  }

  private fail(message: string) {
    clearInterval(this.heartbeat);
    this.dispatchEvent(new ErrorEvent("error", { message }));
  }

  postMessage(data: unknown) {
    this.port.postMessage({ data } satisfies FrameMessage);
  }

  terminate() {
    clearInterval(this.heartbeat);
    this.port.close();
    this.closeHost();
    this.frame.remove();
  }
}
