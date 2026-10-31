import type {
  ApprovalRequest,
  Command,
  EngineEvent,
  WalletReady,
  SyncSummary,
  TauriSwapProgressEvent,
} from "gui-shared/models";
import { createAction } from "@reduxjs/toolkit";
import type { BrowserTakerState } from "./browserTakerSlice";
import type { BrowserSwapsState } from "./browserSwapsSlice";

export const PRIVATE_ENGINE_ERROR =
  "The operation failed. Open the extension's logs for details.";

const PUBLIC_MAKER_ERRORS = [
  "The maker is unavailable after CAPTCHA authorization",
  "The maker did not finish CAPTCHA verification in time",
  "The maker connection closed before CAPTCHA verification finished",
];

export function publicEngineError(error: string): string {
  return (
    PUBLIC_MAKER_ERRORS.find((message) => error.includes(message)) ??
    PRIVATE_ENGINE_ERROR
  );
}

function publicQuery<T extends { type: string; error?: string }>(value: T): T {
  return value.error === undefined
    ? value
    : { ...value, error: publicEngineError(value.error) };
}

function publicOutcome<T extends { type: string }>(value: T): T {
  return value.type === "Failed"
    ? { ...value, content: { error: PRIVATE_ENGINE_ERROR } }
    : value;
}

function publicProgress(value: TauriSwapProgressEvent): TauriSwapProgressEvent {
  return value.type === "CooperativeRedeemRejected"
    ? { type: value.type, content: { reason: PRIVATE_ENGINE_ERROR } }
    : value;
}

function publicSyncSummary(value: SyncSummary | null): SyncSummary | null {
  if (value === null) return null;
  if (value.type !== "Configured") return publicOutcome(value);
  return {
    ...value,
    content: {
      ...value.content,
      servers: value.content.servers.map((server) => {
        const health = structuredClone(server.health);
        if (health.type === "Unavailable" || health.type === "Untrusted") {
          health.content.failure.message = PRIVATE_ENGINE_ERROR;
        }
        return { ...server, url: new URL(server.url).origin, health };
      }),
    },
  };
}

export type PublicWallet = Omit<WalletReady, "mnemonic">;

export function publicWallet(wallet: WalletReady | PublicWallet): PublicWallet {
  return {
    fingerprint: wallet.fingerprint,
    address: wallet.address,
    network: wallet.network,
    peer_id: wallet.peer_id,
  };
}

export function extensionSnapshot(state: {
  browserTaker: BrowserTakerState;
  browserSwaps: BrowserSwapsState;
  rpc: { state: { approvalRequests: Record<string, ApprovalRequest> } };
}) {
  const taker = state.browserTaker;
  const swaps = state.browserSwaps;
  return {
    browserTaker: {
      network: taker.network,
      load: taker.load,
      died: taker.died === null ? null : { reason: PRIVATE_ENGINE_ERROR },
      wallet: taker.wallet === null ? null : publicWallet(taker.wallet),
      bitcoin: taker.bitcoin,
      activeWalletOperation: taker.activeWalletOperation,
      walletOperations: Object.fromEntries(
        Object.entries(taker.walletOperations).map(([kind, outcome]) => [
          kind,
          publicOutcome(outcome),
        ]),
      ),
      quotes: taker.quotes,
      nextRedialAttemptAtMs: taker.nextRedialAttemptAtMs,
      resumableSwaps: taker.resumableSwaps,
      resumableSwapsStatus: publicQuery(taker.resumableSwapsStatus),
      pastSwaps: taker.pastSwaps.map((swap) => ({ ...swap, transactions: [] })),
      pastSwapsStatus: publicQuery(taker.pastSwapsStatus),
      pastSwapsNextOffset:
        taker.pastSwapsNextOffset === undefined
          ? null
          : taker.pastSwapsNextOffset,
      captchaAvailable: taker.captchaAvailable,
      captchaChallenges: taker.captchaChallenges,
      captchaError:
        taker.captchaError === null
          ? null
          : publicEngineError(taker.captchaError),
      captchaRequest: publicQuery(taker.captchaRequest),
      memory: taker.memory,
      memoryStatus: publicQuery(taker.memoryStatus),
      moneroScannerWorkload: taker.moneroScannerWorkload,
      moneroScannerWorkloadStatus: publicQuery(
        taker.moneroScannerWorkloadStatus,
      ),
      syncSummary: publicSyncSummary(taker.syncSummary),
      syncSummaryStatus: publicQuery(taker.syncSummaryStatus),
    },
    browserSwaps: {
      progress: Object.fromEntries(
        Object.entries(swaps.progress).map(([id, value]) => [
          id,
          {
            ...value,
            curr: publicProgress(value.curr),
            prev: value.prev === null ? null : publicProgress(value.prev),
          },
        ]),
      ),
      drivers: Object.fromEntries(
        Object.entries(swaps.drivers).map(([id, driver]) => [
          id,
          {
            ...driver,
            terminal:
              driver.terminal === null ? null : publicOutcome(driver.terminal),
          },
        ]),
      ),
      driversStatus: publicQuery(swaps.driversStatus),
      autoResumeStatus: publicQuery(swaps.autoResumeStatus),
      startFlows: swaps.startFlows,
      approvedAmounts: swaps.approvedAmounts,
      approvedDetails: swaps.approvedDetails,
    },
    approvals: Object.fromEntries(
      Object.entries(state.rpc.state.approvalRequests).filter(
        ([, approval]) => approval.request.type === "LockBitcoin",
      ),
    ),
  };
}

export type ExtensionSnapshot = ReturnType<typeof extensionSnapshot>;
export const extensionSnapshotReceived =
  createAction<ExtensionSnapshot>("extension/snapshot");

export function publicEngineMessage(data: string): string | null {
  const message = JSON.parse(data);
  const event = message as EngineEvent;
  switch (event.channelName) {
    case "BitcoinLockAmountEstimate":
    case "MakerSubscribed":
    case "QuotesProgress":
      return data;
    case "PeerConnection":
      return event.event.change.type === "DialError" ? null : data;
    default:
      return null;
  }
}

export function websiteCommand(input: unknown, moneroNodes: string[]): Command {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid website command");
  }
  const command = input as Command;
  switch (command.cmd) {
    case "sync_wallet":
    case "full_scan_wallet":
    case "list_resumable_swaps":
    case "list_swap_drivers":
    case "memory_usage":
    case "monero_scanner_workload":
    case "sync_summary":
      return { cmd: command.cmd };
    case "validate_monero_address":
    case "validate_bitcoin_address":
    case "estimate_bitcoin_lock":
    case "subscribe_maker":
    case "solve_captcha":
    case "list_past_swaps":
      return { cmd: command.cmd, args: command.args } as Command;
    case "start_swap": {
      const args = command.args;
      if (
        !args ||
        !Array.isArray(args.maker) ||
        args.maker.length === 0 ||
        !args.maker.every(
          (address) => typeof address === "string" && address.length > 0,
        ) ||
        !Number.isSafeInteger(args.btc_sats) ||
        args.btc_sats <= 0 ||
        typeof args.monero_receive_address !== "string" ||
        args.monero_receive_address.trim().length === 0 ||
        (args.bitcoin_refund_address !== undefined &&
          typeof args.bitcoin_refund_address !== "string")
      ) {
        throw new Error("Invalid website swap request");
      }
      return {
        cmd: "start_swap",
        args: {
          maker: args.maker,
          btc_sats: args.btc_sats,
          monero_receive_address: args.monero_receive_address.trim(),
          bitcoin_refund_address:
            args.bitcoin_refund_address?.trim() || undefined,
          monero_nodes: moneroNodes,
        },
      };
    }
    case "resume_swap":
      if (typeof command.args?.swap_id !== "string")
        throw new Error("Invalid swap ID");
      return {
        cmd: "resume_swap",
        args: { swap_id: command.args.swap_id, monero_nodes: moneroNodes },
      };
    case "cancel_swap":
      if (
        typeof command.args?.swap_id !== "string" ||
        typeof command.args?.disable_auto_resume !== "boolean"
      )
        throw new Error("Invalid stop request");
      return {
        cmd: "cancel_swap",
        args: {
          swap_id: command.args.swap_id,
          disable_auto_resume: command.args.disable_auto_resume,
        },
      };
    default:
      throw new Error("This action is only available in the extension");
  }
}
