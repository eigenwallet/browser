import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WebsiteControlReview } from "./WebsiteControlDialog";
import type { WebsiteControl } from "./websiteControl";

vi.mock("gui-shared/components", () => ({
  SatsAmount: ({ amount }: { amount: number }) => (
    <span data-sats={amount}>BTC</span>
  ),
}));

const MONERO =
  "4AdUndXHHZ6cfufTMvppY6JwXNouMBzSkbLYfpAV5Usx3skxNgYeYTRj5UzqtReoS44qo9mtmXCqY45DJ852K5Jv2684Rge";
const MAKER = "/dns4/maker.example/tcp/9939/p2p/12D3KooWExample";

function review(command: WebsiteControl["command"]) {
  const answer = vi.fn();
  const markup = renderToStaticMarkup(
    <WebsiteControlReview
      request={{
        id: "review",
        origin: "https://shop.example",
        command,
        answer,
      }}
      respond={answer}
      error={null}
    />,
  );
  return { markup, answer };
}

function startSwap(bitcoin_refund_address?: string) {
  return review({
    cmd: "start_swap",
    args: {
      btc_sats: 1_250_000,
      monero_receive_address: MONERO,
      maker: [MAKER],
      bitcoin_refund_address,
    },
  } as WebsiteControl["command"]);
}

function testElement(markup: string, testId: string) {
  const start = markup.indexOf(`data-testid="${testId}"`);
  expect(start).toBeGreaterThan(-1);
  return markup.slice(start);
}

describe("WebsiteControlReview", () => {
  it("shows the requesting origin and the exact swap request", () => {
    const { markup, answer } = startSwap();
    expect(markup).toContain("Request an offer from the maker");
    expect(markup).toContain("Initiated on");
    expect(markup.split("shop.example")).toHaveLength(2);

    expect(testElement(markup, "website-control-origin")).toContain(
      "https://shop.example",
    );
    expect(testElement(markup, "website-control-send")).toContain(
      'data-sats="1250000"',
    );
    expect(testElement(markup, "website-control-monero-address")).toContain(
      MONERO,
    );
    expect(markup).not.toContain(
      'data-testid="website-control-refund-address"',
    );
    expect(markup).toContain("Get final offer");
    expect(markup).toContain("Cancel");
    expect(answer).not.toHaveBeenCalled();
  });

  it("always shows the maker address", () => {
    const { markup } = startSwap();

    const details = testElement(markup, "website-control-maker-address");
    expect(markup).toContain("Maker address");
    expect(markup).not.toContain("<details");
    expect(details).toContain(MAKER);
    expect(markup.split(MAKER)).toHaveLength(2);
  });

  it("shows the refund address only when the site sent one", () => {
    const { markup } = startSwap("bc1qrefundexample");

    expect(testElement(markup, "website-control-refund-address")).toContain(
      "bc1qrefundexample",
    );
  });

  it("states no figure the request does not carry", () => {
    const { markup } = startSwap();
    const text = markup.replace(/<[^>]*>/g, " ").toLowerCase();

    for (const invented of ["you receive", "xmr", "fee", "rate", "guarantee"])
      expect(text).not.toContain(invented);
    expect(markup).not.toContain("MuiAlert");
  });

  it.each([
    [true, "Automatic resume will also be disabled."],
    [false, "Automatic resume remains enabled."],
  ])(
    "warns that stopping the driver does not refund (disable resume: %s)",
    (disable_auto_resume, resume) => {
      const { markup } = review({
        cmd: "cancel_swap",
        args: { swap_id: "swap-1", disable_auto_resume },
      } as WebsiteControl["command"]);

      expect(markup).toContain("Stop this swap&#x27;s driver?");
      expect(testElement(markup, "website-control-swap-id")).toContain(
        "swap-1",
      );
      expect(markup).toContain(
        "This stops the driver. It does not refund or undo the swap.",
      );
      expect(markup).toContain(resume);
    },
  );

  it("names the swap a site asks to resume", () => {
    const { markup } = review({
      cmd: "resume_swap",
      args: { swap_id: "swap-2" },
    } as WebsiteControl["command"]);

    expect(markup).toContain("Resume this swap?");
    expect(testElement(markup, "website-control-swap-id")).toContain("swap-2");
    expect(markup).not.toContain("MuiAlert");
  });
});
