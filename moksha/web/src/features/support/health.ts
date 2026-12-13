import type { StorageClassTelemetry } from "@/background/extensionStorage";
import {
  readBrowserStorageDiagnostics,
  requestStorageDiagnostics,
  requestMemoryUsage,
} from "@/engine-client/engine";
import { store } from "@/state/store";

export async function healthReport(): Promise<string> {
  const [browser] = await Promise.all([browserStorage(), refreshEngine()]);
  const {
    engine,
    engineQueries: queries,
    engineResources: { memory, storageDiagnostics },
    maker,
    swaps,
    walletSync: { syncSummary, apolloStatus },
  } = store.getState();
  const latest = memory.at(-1);
  const drivers = Object.values(swaps.drivers);
  const servers =
    syncSummary?.type === "Configured" ? syncSummary.content.servers : null;
  const storage =
    queries.storageDiagnostics.type === "ready" ? storageDiagnostics : null;

  return JSON.stringify(
    {
      version: import.meta.env.VITE_MOKSHA_VERSION,
      engine: {
        phase: status(engine.lifecycle.phase, [
          "downloading",
          "starting",
          "ready",
          "dead",
        ]),
        recovery: engine.recovery === true,
        crashes: engine.crashes.reports.length,
        memoryQuery: queryStatus(queries.memoryUsage.type),
        memory:
          latest == null
            ? null
            : {
                samples: memory.length,
                latestBytes: metric(latest.bytes),
                peakBytes: metric(
                  Math.max(...memory.map((sample) => sample.bytes)),
                ),
                ageSeconds: metric(Math.floor((Date.now() - latest.at) / 1000)),
              },
      },
      maker: {
        subscription: status(maker.makerSubscription?.type, [
          "requested",
          "subscribed",
          "failed",
        ]),
        pendingRedials: Object.keys(maker.nextRedialAttemptAtMs).length,
        quotes: Object.keys(maker.quotes).length,
      },
      swaps: {
        query: queryStatus(queries.swapDrivers.type),
        active: drivers.filter((driver) => driver.phase !== null).length,
        failed: drivers.filter((driver) => driver.terminal?.type === "Failed")
          .length,
      },
      sync: {
        query: queryStatus(queries.syncSummary.type),
        state: status(syncSummary?.type, [
          "NotConfigured",
          "Checking",
          "Failed",
          "Configured",
        ]),
        servers: servers && {
          total: servers.length,
          unhealthy: servers.filter(
            (server) => server.health.type !== "Healthy",
          ).length,
          overQuota: servers.filter((server) => server.quota_exceeded).length,
          awaitingWhitelist: servers.filter(
            (server) => server.whitelist_pending,
          ).length,
        },
      },
      backups: {
        query: queryStatus(queries.apolloStatus.type),
        retrying: apolloStatus?.swaps.filter(
          (swap) => swap.state === "Retrying",
        ).length,
        abandoned: apolloStatus?.swaps.filter(
          (swap) => swap.state === "Abandoned",
        ).length,
      },
      storage: {
        browser,
        query: queryStatus(queries.storageDiagnostics.type),
        engine: storage && {
          documents: storage.documents.length,
          notDurable: storage.documents.filter((doc) => !doc.durable).length,
          missingDependencies: storage.documents.filter(
            (doc) => doc.missing_deps > 0,
          ).length,
          swapIssues: storage.swap_issues.length,
          restoreCommitted: storage.restore_journal.type === "Committed",
        },
      },
    },
    null,
    2,
  );
}

async function browserStorage() {
  const diagnostics = await readBrowserStorageDiagnostics().catch(() => null);
  if (!diagnostics) return null;
  const { estimate, logs, telemetry } = diagnostics;
  return {
    usageBytes: metric(estimate?.usage),
    quotaBytes: metric(estimate?.quota),
    logs: logs && {
      bytes: metric(logs.bytes),
      chunks: metric(logs.chunks),
      lines: metric(logs.lines),
      maxLines: metric(logs.maxLines),
    },
    file: telemetry && storageClass(telemetry.file),
    cache: telemetry && storageClass(telemetry.cache),
  };
}

function storageClass(stats: StorageClassTelemetry) {
  return {
    queueDepth: metric(stats.queueDepth),
    inFlight: metric(stats.inFlight),
    completed: metric(stats.completed),
    failed: metric(stats.failed),
    retries: metric(stats.retries),
    timeouts: metric(stats.timeouts),
    lastLatencyMs: metric(stats.lastLatencyMs),
    maxLatencyMs: metric(stats.maxLatencyMs),
  };
}

function metric(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function queryStatus(value: string) {
  return status(value, ["idle", "pending", "ready", "failed"]);
}

function status(value: string | undefined, allowed: string[]) {
  return value !== undefined && allowed.includes(value) ? value : null;
}

async function refreshEngine() {
  const state = store.getState();
  if (state.engine.lifecycle.phase !== "ready") return;
  const before = state.engineQueries.storageDiagnostics;
  requestMemoryUsage();
  requestStorageDiagnostics();
  await new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }
    function check() {
      const current = store.getState().engineQueries.storageDiagnostics;
      if (current !== before && current.type !== "pending") finish();
    }
    const timer = setTimeout(finish, 3000);
    const unsubscribe = store.subscribe(check);
    check();
  });
}
