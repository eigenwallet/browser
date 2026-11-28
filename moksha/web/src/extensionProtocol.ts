import type {
  ApprovalRequest,
  BidQuote,
  Command,
  EngineEvent,
  LockBitcoinDetails,
  MakerMultiaddr,
  WalletReady,
  SyncSummary,
  TauriSwapProgressEvent,
} from "gui-shared/models";
import { SwapSetupErrorKind } from "gui-shared/models";
import { createAction } from "@reduxjs/toolkit";
import type {
  BrowserTakerState,
  PagePastSwapRow,
} from "./browserTakerSlice";
import type { BrowserStartFlow, BrowserSwapsState } from "./browserSwapsSlice";
import { WebsiteRequestRefused } from "./websiteControl";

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
  switch (value.type) {
    case "CooperativeRedeemRejected":
      return { type: value.type, content: { reason: PRIVATE_ENGINE_ERROR } };
    case "XmrRedeemPublished":
      return { ...value, content: { ...value.content, xmr_receive_pool: [] } };
    case "XmrRedeemed":
      return { ...value, content: { ...value.content, xmr_receive_pool: [] } };
    default:
      return value;
  }
}

function publicDetails(details: LockBitcoinDetails): LockBitcoinDetails {
  return { ...details, monero_receive_pool: [] };
}

function publicStartFlow({
  swap_id,
  request,
}: BrowserStartFlow): BrowserStartFlow {
  const { step } = request;
  if (step.type !== "Approve") return { swap_id, request };
  return {
    swap_id,
    request: {
      ...request,
      step: {
        ...step,
        content: {
          ...step.content,
          context: {},
          details: publicDetails(step.content.details),
        },
      },
    },
  };
}

function publicApproval(approval: ApprovalRequest): ApprovalRequest {
  return approval.request.type === "LockBitcoin"
    ? {
        ...approval,
        request: {
          ...approval.request,
          content: publicDetails(approval.request.content),
        },
      }
    : approval;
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
      lifecycle:
        taker.lifecycle.phase === "dead"
          ? {
              phase: "dead" as const,
              death: { reason: PRIVATE_ENGINE_ERROR },
              wasReady: taker.lifecycle.wasReady,
            }
          : taker.lifecycle,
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
      pastSwaps: taker.pastSwaps.map((row): PagePastSwapRow =>
        row.type === "Unreadable"
          ? {
              type: "Unreadable",
              content: {
                swap_id: row.content.swap_id,
                finished_at_micros: row.content.finished_at_micros,
                error: publicEngineError(row.content.error),
              },
            }
          : {
              type: "Readable",
              content: {
                swap_id: row.content.swap_id,
                btc_amount: row.content.btc_amount,
                xmr_amount: row.content.xmr_amount,
                state_name: row.content.state_name,
                finished_at_micros: row.content.finished_at_micros,
                transactions: [],
              },
            },
      ),
      pastSwapsStatus: publicQuery(taker.pastSwapsStatus),
      pastSwapsNextOffset:
        taker.pastSwapsNextOffset === undefined
          ? null
          : taker.pastSwapsNextOffset,
      captchaChallenges: taker.captchaChallenges
        .filter(
          (challenge) =>
            !taker.captchaOtherMethodsRunning.includes(challenge.request_id),
        )
        .map((challenge) => ({
          request_id: challenge.request_id,
          site_key: challenge.site_key,
          timeout_secs: challenge.timeout_secs,
          required: challenge.required,
          received_at_ms: challenge.received_at_ms,
        })),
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
              driver.terminal?.type === "Failed"
                ?
                  {
                    type: "Failed" as const,
                    content: {
                      error: PRIVATE_ENGINE_ERROR,
                      kind: driver.terminal.content.kind,
                    },
                  }
                : driver.terminal,
          },
        ]),
      ),
      driversStatus: publicQuery(swaps.driversStatus),
      autoResumeStatus: publicQuery(swaps.autoResumeStatus),
      startFlows: Object.fromEntries(
        Object.entries(swaps.startFlows).map(([id, flow]) => [
          id,
          publicStartFlow(flow),
        ]),
      ),
      approvedAmounts: swaps.approvedAmounts,
      approvedDetails: Object.fromEntries(
        Object.entries(swaps.approvedDetails).map(([id, details]) => [
          id,
          publicDetails(details),
        ]),
      ),
    },
    approvals: Object.fromEntries(
      Object.entries(state.rpc.state.approvalRequests)
        .filter(([, approval]) => approval.request.type === "LockBitcoin")
        .map(([id, approval]) => [id, publicApproval(approval)]),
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

export type WebsiteStartCommand = {
  cmd: "start_swap";
  args: { maker: MakerMultiaddr[]; btc_sats: number };
};

export type WebsiteHostCommand =
  | Exclude<Command, { cmd: "start_swap" }>
  | {
      cmd: "start_swap";
      args: WebsiteStartCommand["args"] & { monero_nodes: string[] };
    };

export function checkMakerAmount(
  maker: readonly string[],
  lockSats: number,
  quotes: Record<string, BidQuote>,
) {
  const peer = maker[0].split("/p2p/").at(-1)!;
  const quote = quotes[peer];
  if (quote === undefined)
    throw new WebsiteRequestRefused(
      "The maker has not sent a quote yet. Try again in a moment.",
      SwapSetupErrorKind.MakerUnavailable,
    );
  if (lockSats < quote.min_quantity || lockSats > quote.max_quantity)
    throw new WebsiteRequestRefused(
      `The maker accepts between ${quote.min_quantity} and ${quote.max_quantity} sats, not ${lockSats}.`,
      SwapSetupErrorKind.AmountNotAccepted,
    );
}

export function websiteCommand(
  input: unknown,
  moneroNodes: string[],
): WebsiteHostCommand {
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
        args.btc_sats <= 0
      ) {
        throw new Error("Invalid website swap request");
      }
      if (
        ["monero_receive_address", "bitcoin_refund_address"].some(
          (address) => address in args,
        )
      ) {
        throw new WebsiteRequestRefused(
          "A website cannot choose swap addresses. Enter them in the wallet extension.",
        );
      }
      return {
        cmd: "start_swap",
        args: {
          maker: args.maker,
          btc_sats: args.btc_sats,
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
