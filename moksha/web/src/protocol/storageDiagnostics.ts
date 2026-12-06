import type { StorageBridgeTelemetry } from "@/background/extensionStorage";
import type { LogStorageStats } from "@/engine-client/logArchive";

export interface BrowserStorageDiagnostics {
  telemetry: StorageBridgeTelemetry | null;
  estimate: { usage: number | null; quota: number | null } | null;
  logs: LogStorageStats | null;
}
