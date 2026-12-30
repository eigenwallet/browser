import type { EngineFrameStart, FrameMessage } from "./engineFrameProtocol";

declare const __ENGINE_WORKER_SOURCE__: string;

addEventListener(
  "message",
  ({ data, ports: [port, host] }: MessageEvent<EngineFrameStart>) => {
    const post = (message: FrameMessage) => port.postMessage(message);
    const worker = new Worker(
      URL.createObjectURL(
        new Blob([__ENGINE_WORKER_SOURCE__], { type: "text/javascript" }),
      ),
    );
    worker.onmessage = (event) => post({ data: event.data });
    worker.onmessageerror = () => post({ workerMessageError: true });
    worker.onerror = (event) =>
      post({ workerError: event.message || "the worker stopped" });
    worker.postMessage(data, [host]);
    port.onmessage = ({ data: message }: MessageEvent<FrameMessage>) => {
      if ("ping" in message) post({ pong: true });
      else if ("data" in message) worker.postMessage(message.data);
    };
  },
  { once: true },
);
