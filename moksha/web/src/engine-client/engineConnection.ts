import type { CommandRequest } from "gui-shared/models";

export interface EngineMessageHandler {
  message(data: string): void;
  failure(reason: string): void;
}

export interface EngineChannel {
  kind: "channel";
  send(request: CommandRequest): void;
  onMessage(handler: EngineMessageHandler): void;
  close(): void;
}

export interface WidgetChannel {
  kind: "widget";
  send(request: CommandRequest): void;
  onMessage(handler: (data: string) => void): void;
  fail(reason: string): void;
}

export interface EngineDelegate {
  kind: "delegate";
  call(name: string, args: unknown[]): Promise<unknown>;
  restartOwner(name: "closeWallet" | "restartInRecovery"): Promise<void>;
  reloadEngine(): Promise<void>;
}

export type EngineConnection = EngineChannel | WidgetChannel | EngineDelegate;
