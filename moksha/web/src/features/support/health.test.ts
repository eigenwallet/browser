import { expect, it, vi } from "vitest";
import { healthReport } from "./health";

const { getState, readBrowserStorageDiagnostics } = vi.hoisted(() => ({
  getState: vi.fn(),
  readBrowserStorageDiagnostics: vi.fn(),
}));

vi.mock("@/state/store", () => ({
  store: { getState, subscribe: () => () => {} },
}));
vi.mock("@/engine-client/engine", () => ({
  readBrowserStorageDiagnostics,
  requestStorageDiagnostics: vi.fn(),
  requestMemoryUsage: vi.fn(),
}));

const secret = "private-wallet-data";

function state() {
  const query = { type: "ready", error: secret };
  return {
    wallet: { seed: secret, balance: 123456789 },
    engine: {
      lifecycle: { phase: "ready" },
      crashes: { reports: [{ stack: secret }] },
    },
    engineQueries: {
      memoryUsage: query,
      swapDrivers: query,
      syncSummary: query,
      apolloStatus: query,
      storageDiagnostics: query,
    },
    engineResources: {
      memory: [{ bytes: 42, at: Date.now() }],
      storageDiagnostics: {
        documents: [{ id: secret, durable: false, missing_deps: 1 }],
        swap_issues: [secret],
        restore_journal: { type: "Committed" },
      },
    },
    maker: {
      makerSubscription: { type: secret },
      nextRedialAttemptAtMs: { [secret]: 1 },
      quotes: { [secret]: { amount: 123456789 } },
    },
    swaps: { drivers: { [secret]: { phase: secret } } },
    walletSync: {
      syncSummary: {
        type: "Configured",
        content: { servers: [{ url: secret, health: { type: "Healthy" } }] },
      },
      apolloStatus: { swaps: [{ id: secret, state: "Retrying" }] },
    },
  };
}

it("reports counts and metrics without identifiers, amounts or raw diagnostics", async () => {
  getState.mockImplementation(state);
  readBrowserStorageDiagnostics.mockResolvedValueOnce({
    estimate: { usage: 100, quota: secret },
    logs: { lines: 7, content: secret },
  });

  const body = await healthReport();
  expect(body).not.toContain(secret);
  expect(body).not.toContain("123456789");
  expect(JSON.parse(body)).toMatchObject({
    engine: { crashes: 1, memory: { latestBytes: 42 } },
    maker: { subscription: null, quotes: 1, pendingRedials: 1 },
    swaps: { active: 1 },
    sync: { servers: { total: 1 } },
    backups: { retrying: 1 },
    storage: {
      browser: { usageBytes: 100, quotaBytes: null, logs: { lines: 7 } },
      engine: { notDurable: 1, swapIssues: 1 },
    },
  });
});

it("omits stale storage data and browser errors when diagnostics fail", async () => {
  const snapshot = state();
  snapshot.engineQueries.storageDiagnostics = { type: "failed", error: secret };
  getState.mockImplementation(() => structuredClone(snapshot));
  readBrowserStorageDiagnostics.mockRejectedValueOnce(new Error(secret));

  const body = await healthReport();
  expect(body).not.toContain(secret);
  expect(JSON.parse(body).storage).toEqual({
    browser: null,
    engine: null,
    query: "failed",
  });
});
