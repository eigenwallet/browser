import type { BidQuote, Command, MakerMultiaddr } from "gui-shared/models";
import { SwapSetupErrorKind } from "gui-shared/models";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import { websiteQuote } from "@/features/swap-setup/swapAmount";
import type { SiteMaker } from "@/makerConfig";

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

export type WebsiteStartCommand = {
  cmd: "start_swap";
  args: { entered_sats: number };
};

export type WebsiteHostCommand =
  | Exclude<Command, { cmd: "start_swap" }>
  | {
      cmd: "start_swap";
      args: {
        maker: MakerMultiaddr[];
        monero_nodes: string[];
      };
      enteredSats: number;
    };

export function checkMakerAmount(
  maker: readonly string[],
  lockSats: number,
  quotes: Record<string, BidQuote>,
) {
  const peer = maker[0].split("/p2p/").at(-1)!;
  const quote = websiteQuote(quotes[peer]);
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
  maker: SiteMaker,
): WebsiteHostCommand {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid website command");
  }
  const command = input as Command;
  const routes = maker.addresses ?? [maker.address];
  switch (command.cmd) {
    case "sync_wallet":
    case "list_swap_drivers":
      return { cmd: command.cmd };
    case "estimate_bitcoin_lock":
      return { cmd: command.cmd, args: command.args };
    case "subscribe_maker":
      return {
        cmd: "subscribe_maker",
        args: { maker: routes, quote_url: maker.quoteUrl },
      };
    case "solve_captcha":
      return { cmd: "solve_captcha", args: { maker: routes } };
    case "start_swap": {
      const args: unknown = command.args;
      if (
        args === null ||
        typeof args !== "object" ||
        Object.keys(args).join() !== "entered_sats"
      )
        throw new Error("Invalid website swap request");
      const { entered_sats } = args as { entered_sats: unknown };
      if (!Number.isSafeInteger(entered_sats) || (entered_sats as number) <= 0)
        throw new Error("Invalid website swap request");
      if (moneroNodes.length === 0)
        throw new WebsiteRequestRefused(
          "Add a Monero node in the settings of the Eigenwallet extension, then try again.",
          SwapSetupErrorKind.NoMoneroNode,
        );
      return {
        cmd: "start_swap",
        args: {
          maker: routes,
          monero_nodes: moneroNodes,
        },
        enteredSats: entered_sats as number,
      };
    }
    default:
      throw new Error("This action is only available in the extension");
  }
}
