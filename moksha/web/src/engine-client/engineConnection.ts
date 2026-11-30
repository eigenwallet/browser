import type { CommandRequest } from "gui-shared/models";
import type { WalletUiLogUpdate } from "@/protocol/walletUiProtocol";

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

export interface EngineDelegate {
  kind: "delegate";
  call(name: string, args: unknown[]): Promise<unknown>;
  restartOwner(name: "closeWallet" | "restartInRecovery"): Promise<void>;
  reloadEngine(): Promise<void>;
  observeLogs(listener: (update: WalletUiLogUpdate) => void): () => void;
}

export type EngineConnection = EngineChannel | EngineDelegate;
