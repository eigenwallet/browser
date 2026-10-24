import { extensionRole } from "./extensionRole";

export interface EngineCrash {
  id: string;
  occurredAt: string;
  network: string;
  wasmHash: string | null;
  expectedWasmHash: string | null;
  userAgent: string;
  detail: string;
}

const PREFIX = "moksha-engine-crash:";
export interface CrashSnapshot {
  reports: EngineCrash[];
  historyError: string | null;
  saveError: string | null;
  unsavedReports: EngineCrash[];
}

export function createCrashStore(storage: () => Storage) {
  const listeners = new Set<() => void>();
  let snapshot: CrashSnapshot = {
    reports: [],
    historyError: null,
    saveError: null,
    unsavedReports: [],
  };
  try {
    const disk = storage();
    for (let index = 0; index < disk.length; index++) {
      const key = disk.key(index);
      if (!key?.startsWith(PREFIX)) continue;
      try {
        const value = disk.getItem(key);
        if (value === null) throw new Error(`Crash report ${key} disappeared`);
        const report: unknown = JSON.parse(value);
        if (report === null || typeof report !== "object") {
          throw new Error(`Invalid crash report ${key}`);
        }
        const fields = report as Record<string, unknown>;
        for (const name of [
          "id",
          "occurredAt",
          "network",
          "userAgent",
          "detail",
        ]) {
          if (typeof fields[name] !== "string")
            throw new Error(`Invalid ${name} in ${key}`);
        }
        for (const name of ["wasmHash", "expectedWasmHash"]) {
          if (fields[name] !== null && typeof fields[name] !== "string") {
            throw new Error(`Invalid ${name} in ${key}`);
          }
        }
        snapshot.reports.push(report as EngineCrash);
      } catch (error) {
        snapshot.historyError = `Could not read crash history: ${String(error)}`;
      }
    }
    snapshot.reports.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  } catch (error) {
    snapshot.historyError = `Could not read crash history: ${String(error)}`;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      try {
        const disk = storage();
        const keys = [];
        for (let index = 0; index < disk.length; index++) {
          const key = disk.key(index);
          if (key?.startsWith(PREFIX)) keys.push(key);
        }
        for (const key of keys) disk.removeItem(key);
        const reports = snapshot.unsavedReports;
        const unsavedReports: EngineCrash[] = [];
        let saveError: string | null = null;
        for (const report of reports) {
          try {
            disk.setItem(PREFIX + report.id, JSON.stringify(report));
          } catch (failure) {
            unsavedReports.push(report);
            saveError = saveFailure(failure);
          }
        }
        snapshot = { reports, unsavedReports, historyError: null, saveError };
      } catch (error) {
        snapshot = {
          ...snapshot,
          historyError: `Could not clear crash history: ${String(error)}`,
        };
      }
      for (const listener of listeners) listener();
    },
    record(report: EngineCrash) {
      if (snapshot.reports.some((saved) => saved.id === report.id)) return;
      let saveError = snapshot.saveError;
      let unsavedReports = snapshot.unsavedReports;
      try {
        storage().setItem(PREFIX + report.id, JSON.stringify(report));
      } catch (failure) {
        saveError = saveFailure(failure);
        unsavedReports = [report, ...unsavedReports];
      }
      snapshot = {
        ...snapshot,
        reports: [report, ...snapshot.reports],
        unsavedReports,
        saveError,
      };
      for (const listener of listeners) listener();
    },
  };
}

function saveFailure(failure: unknown): string {
  return `Could not save a crash. Copy unsaved reports before reloading: ${String(failure)}`;
}

export function createCrashReplica() {
  const listeners = new Set<() => void>();
  let snapshot: CrashSnapshot = {
    reports: [],
    historyError: null,
    saveError: null,
    unsavedReports: [],
  };
  let clearOwner: (() => void) | null = null;
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      if (clearOwner === null)
        throw new Error("This wallet tab is not connected to the extension");
      clearOwner();
    },
    record(): never {
      throw new Error("Only the extension's background page records crashes");
    },
    connect(clear: () => void) {
      clearOwner = clear;
    },
    received(next: CrashSnapshot) {
      if (JSON.stringify(next) === JSON.stringify(snapshot)) return;
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
}

export const crashReplica =
  extensionRole === "ui" ? createCrashReplica() : null;
export const browserCrashes =
  crashReplica ?? createCrashStore(() => window.localStorage);

export function formatEngineCrash(report: EngineCrash): string {
  return `Engine crash ${report.id}\nTime: ${report.occurredAt}\nNetwork: ${report.network}\nLoaded Wasm: ${report.wasmHash ?? "not loaded"}\nExpected Wasm: ${report.expectedWasmHash ?? "not specified"}\nBrowser: ${report.userAgent}\n\n${report.detail}`;
}
