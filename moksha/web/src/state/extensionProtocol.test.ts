import {
  type BidQuote,
  BitcoinLockEstimatePurpose,
  type Command,
  SwapSetupErrorKind,
} from "gui-shared/models";
import { expect, it } from "vitest";
import {
  checkMakerAmount,
  websiteCommand,
  PRIVATE_ENGINE_ERROR,
  publicEngineError,
} from "./extensionProtocol";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";

const MAKER = {
  label: "Tag maker",
  address: "/dns4/maker.test/tcp/443/wss/p2p/peer",
  addresses: [
    "/dns4/maker.test/tcp/443/wss/p2p/peer",
    "/dns4/backup.test/tcp/443/wss/p2p/peer",
  ],
  quoteUrl: "https://maker.test/quote",
};

it.each([
  "get_seed_phrase",
  "get_setup_seed",
  "export_wallet_backup",
  "setup_wallet",
  "resolve_setup",
  "resolve_approval",
  "resolve_swap_start",
  "resolve_captcha",
  "resume_all_swaps",
  "apollo_status",
  "list_wallet_transactions",
  "future_command",
  "resume_swap",
  "wake_retry",
  "list_resumable_swaps",
  "cancel_swap",
  "full_scan_wallet",
  "memory_usage",
  "sync_summary",
  "list_past_swaps",
  "validate_monero_address",
  "validate_bitcoin_address",
])("refuses the privileged command %s from a widget", (cmd) => {
  expect(() =>
    websiteCommand({ cmd, args: { accept: true } }, [], MAKER),
  ).toThrow(
    "only available in the extension",
  );
});

it.each([
  { cmd: "sync_wallet" },
  { cmd: "list_swap_drivers" },
  {
    cmd: "estimate_bitcoin_lock",
    args: {
      query_id: "query",
      purpose: BitcoinLockEstimatePurpose.Entered,
      input: { type: "Entered", content: { entered_sats: 10_000 } },
    },
  },
] satisfies Command[])(
  "passes the widget command $cmd to the host as it is",
  (command) => {
    expect(websiteCommand(command, [], MAKER)).toEqual(command);
  },
);

it.each([
  ...[
    "The maker is unavailable after CAPTCHA authorization",
    "The maker did not finish CAPTCHA verification in time",
    "The maker connection closed before CAPTCHA verification finished",
  ].map((message) => [`Could not connect: ${message}: ${message}`, message]),
  ["Could not open /Users/me/wallet.db", PRIVATE_ENGINE_ERROR],
])("tells a site %j as %j", (error, expected) => {
  expect(publicEngineError(error)).toBe(expected);
});

it("adds the wallet's nodes and the website's maker to a swap request", () => {
  expect(
    websiteCommand({ cmd: "start_swap", args: { entered_sats: 10000 } }, [
      "https://wallet-node.test",
    ], MAKER),
  ).toEqual({
    cmd: "start_swap",
    args: {
      maker: MAKER.addresses,
      monero_nodes: ["https://wallet-node.test"],
    },
    enteredSats: 10000,
  });
});

it("refuses a swap request when the wallet has no Monero node", () => {
  expect(() =>
    websiteCommand({ cmd: "start_swap", args: { entered_sats: 10000 } }, [], MAKER),
  ).toThrow(
    expect.objectContaining({
      constructor: WebsiteRequestRefused,
      kind: SwapSetupErrorKind.NoMoneroNode,
    }),
  );
});

it.each(["subscribe_maker", "solve_captcha"] as const)(
  "replaces the maker arguments of %s with the website's maker",
  (cmd) => {
    const command = websiteCommand(
      {
        cmd,
        args: { maker: ["/dns4/evil.test/p2p/evil"], quote_url: "http://evil" },
      },
      [],
      MAKER,
    );
    expect(command).toEqual({
      cmd,
      args:
        cmd === "subscribe_maker"
          ? { maker: MAKER.addresses, quote_url: MAKER.quoteUrl }
          : { maker: MAKER.addresses },
    });
  },
);

it("dials a maker without a route list by its address", () => {
  const { addresses: _, ...single } = MAKER;
  expect(websiteCommand({ cmd: "solve_captcha" }, [], single)).toEqual({
    cmd: "solve_captcha",
    args: { maker: [MAKER.address] },
  });
});

it.each([
  ["below", 999],
  ["above", 2_001],
])("refuses an amount %s the maker's quote", (_, sats) => {
  const quotes = {
    peer: { price: 1, min_quantity: 1_000, max_quantity: 2_000 },
  } as unknown as Record<string, BidQuote>;
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], sats, quotes),
  ).toThrow(`The maker accepts between 1000 and 2000 sats, not ${sats}.`);
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], 1_500, quotes),
  ).not.toThrow();
});

it("reports an unavailable maker when the quote turns zero before start", () => {
  const quotes = {
    peer: { price: 0, min_quantity: 0, max_quantity: 0 },
  } as unknown as Record<string, BidQuote>;
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], 19_000, quotes),
  ).toThrow(expect.objectContaining({ kind: SwapSetupErrorKind.MakerUnavailable }));
});

it("refuses an amount with no quote to check it against", () => {
  expect(() => checkMakerAmount(["/dns4/maker/p2p/peer"], 1, {})).toThrow(
    WebsiteRequestRefused,
  );
});

it.each([
  undefined,
  null,
  {},
  { btc_sats: 10000 },
  { entered_sats: -1 },
  { entered_sats: 1.5 },
  { entered_sats: "10000" },
  { entered_sats: 10000, btc_sats: 9000 },
  { entered_sats: 10000, maker: ["/maker"] },
  { entered_sats: 10000, monero_nodes: ["https://attacker.test"] },
  { entered_sats: 10000, monero_receive_address: "attacker" },
  { entered_sats: 10000, bitcoin_refund_address: "attacker" },
  { entered_sats: 10000, website_origin: "https://spoofed.test" },
])("rejects the swap request %j", (args) => {
  expect(() => websiteCommand({ cmd: "start_swap", args }, [], MAKER)).toThrow(
    "Invalid website swap request",
  );
});
