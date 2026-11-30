import type { EngineChannel } from "@/engine-client/engineConnection";
import { extensionStorageBridge } from "./extensionStorage";

const buildVersion = new URL(import.meta.url).pathname;

function versionedAssetUrl(asset: string): URL {
  const url = new URL(asset, document.baseURI);
  url.searchParams.set("v", buildVersion);
  return url;
}

export interface WorkerConnection extends EngineChannel {
  worker: Worker;
  storageSettled: () => Promise<void>;
}

export function createWorkerConnection(): WorkerConnection {
  const worker = new Worker(versionedAssetUrl("extension-worker.js"), {
    type: "module",
  });
  const storageSettled = extensionStorageBridge()(worker);
  return {
    kind: "channel",
    worker,
    storageSettled,
    send: (request) => worker.postMessage(request),
    onMessage(handler) {
      worker.onerror = (event) => {
        const error: unknown = event.error;
        const message = error instanceof Error ? String(error) : event.message;
        const stack =
          error instanceof Error && error.stack
            ? error.stack.startsWith(message)
              ? error.stack
              : `${message}\n${error.stack}`
            : message;
        handler.failure(String(stack || "the worker stopped"));
      };

      worker.onmessageerror = () => {
        handler.failure("a message from the engine could not be read");
      };

      worker.onmessage = ({ data }: MessageEvent<string>) =>
        handler.message(data);
    },
    close: () => worker.terminate(),
  };
}
