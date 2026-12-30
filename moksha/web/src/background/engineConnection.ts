import type { EngineEvent } from "gui-shared/models";
import type { EngineChannel } from "@/engine-client/engineConnection";
import {
  extensionStorageBridge,
  type StorageBridgeTelemetry,
} from "./extensionStorage";
import { engineStorageArea } from "./walletStore";
import { EngineFrame } from "../../chrome/engineFrameHost";
import { logStorageBridge } from "./logStorageBridge";

const buildVersion = new URL(import.meta.url).pathname;

function versionedAssetUrl(asset: string): URL {
  const url = new URL(asset, document.baseURI);
  url.searchParams.set("v", buildVersion);
  return url;
}

export type EngineWorker = Pick<
  Worker,
  "addEventListener" | "removeEventListener" | "postMessage" | "terminate"
>;

export interface WorkerConnection extends EngineChannel {
  worker: EngineWorker;
  storageSettled: () => Promise<void>;
  storageTelemetry: () => StorageBridgeTelemetry;
}

export function createWorkerConnection(onWalletStoreLost: () => void): WorkerConnection {
  const url = versionedAssetUrl("extension-worker.js");
  const worker: EngineWorker =
    import.meta.env.VITE_EXTENSION_BROWSER === "chrome"
      ? (new EngineFrame(url) as EngineWorker)
      : new Worker(url, { type: "module" });
  const storage = extensionStorageBridge(engineStorageArea(), onWalletStoreLost)(worker);
  logStorageBridge()(worker);
  return {
    kind: "channel",
    worker,
    storageSettled: storage.settled,
    storageTelemetry: storage.telemetry,
    send: (request) => worker.postMessage(request),
    onMessage(handler) {
      worker.addEventListener("error", (event) => {
        const error: unknown = event.error;
        const message = error instanceof Error ? String(error) : event.message;
        const stack =
          error instanceof Error && error.stack
            ? error.stack.startsWith(message)
              ? error.stack
              : `${message}\n${error.stack}`
            : message;
        handler.failure(String(stack || "the worker stopped"));
      });

      worker.addEventListener("messageerror", () => {
        handler.failure("a message from the engine could not be read");
      });

      worker.addEventListener(
        "message",
        ({ data }: MessageEvent<string | EngineEvent>) => handler.message(data),
      );
    },
    close: () => worker.terminate(),
  };
}
