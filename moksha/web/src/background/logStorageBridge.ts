import type { EngineWorker } from "@/background/engineConnection";
import { appendLogs, RETAINED_LINES } from "@/engine-client/logArchive";

interface AppendLogsRequest {
  id?: number;
  lines: unknown;
}

export function logStorageBridge(
  append: (lines: string[]) => Promise<void> = appendLogs,
): (worker: EngineWorker) => void {
  return (worker) => {
    worker.addEventListener("message", (event) => {
      const request = (
        event.data as { appendLogsRequest?: AppendLogsRequest } | null
      )?.appendLogsRequest;
      if (!request) return;
      event.stopImmediatePropagation();

      const run = async () => {
        if (
          !Array.isArray(request.lines) ||
          request.lines.length > RETAINED_LINES ||
          !request.lines.every((line): line is string => typeof line === "string")
        ) {
          throw new Error("Invalid log batch");
        }
        await append(request.lines);
      };

      const done = run();
      if (typeof request.id === "number") {
        const id = request.id;
        void done
          .then(
            () => ({ ok: true as const }),
            (error: unknown) => ({ ok: false as const, error: String(error) }),
          )
          .then((response) => {
            worker.postMessage({
              appendLogsResponse: { id, response },
            });
          });
      } else {
        void done.catch((error: unknown) => {
          console.error("Failed to persist worker log batch:", error);
        });
      }
    });
  };
}
