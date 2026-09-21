import type { CliLog } from "#models/cliModel.ts";
import type { HashedLog } from "#store/features/logsSlice.ts";
import type { GetLogsResponse } from "#models/tauriModel.ts";
import type { MoneroRecoveryResponse } from "#models/rpcModel.ts";

export interface Host {
  isTestnet(): boolean;

  copyToClipboard(content: string): Promise<void>;

  openExternalUrl(url: string): Promise<void>;

  getVersion(): Promise<string | undefined>;

  observeLogs(listener: (scrollback: LogScrollback) => void): () => void;

  swap: SwapCommands;
}

export interface LogScrollback {
  logs: HashedLog[] | null;

  failure: Error | null;
}

export interface SwapCommands {
  buyXmr(): Promise<unknown>;

  resolveApproval<T>(requestId: string, accept: T): Promise<void>;

  refreshP2P(): Promise<void>;

  getMoneroRecoveryKeys(swapId: string): Promise<MoneroRecoveryResponse>;

  getLogsOfSwap(swapId: string, redact: boolean): Promise<GetLogsResponse>;

  redactLogs(logs: (string | CliLog)[]): Promise<(string | CliLog)[]>;
}

let current: Host | null = null;

export function configureHost(host: Host): void {
  current = host;
}

export function host(): Host {
  if (current === null) {
    throw new Error(
      "gui-shared was used before the app called configureHost(). The app's entry point has to declare its host before it renders anything.",
    );
  }

  return current;
}

export function isTestnet(): boolean {
  return host().isTestnet();
}

export function copyToClipboard(content: string): Promise<void> {
  return host().copyToClipboard(content);
}

export function openExternalUrl(url: string): Promise<void> {
  return host().openExternalUrl(url);
}

export function observeLogs(
  listener: (scrollback: LogScrollback) => void,
): () => void {
  return host().observeLogs(listener);
}
