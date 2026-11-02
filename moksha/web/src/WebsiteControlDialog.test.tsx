import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WebsiteControlReview } from "./WebsiteControlDialog";
import type { WebsiteControl } from "./websiteControl";

function review(command: WebsiteControl["command"], stopsBeforeLock = false) {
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
      stopsBeforeLock={stopsBeforeLock}
      error={null}
    />,
  );
  return { markup, answer };
}

function testElement(markup: string, testId: string) {
  const start = markup.indexOf(`data-testid="${testId}"`);
  expect(start).toBeGreaterThan(-1);
  return markup.slice(start);
}

describe("WebsiteControlReview", () => {
  it("shows the requesting origin and the swap it names", () => {
    const { markup, answer } = review({
      cmd: "resume_swap",
      args: { swap_id: "swap-2" },
    } as WebsiteControl["command"]);

    expect(markup).toContain("Initiated on");
    expect(markup.split("shop.example")).toHaveLength(2);
    expect(testElement(markup, "website-control-origin")).toContain(
      "https://shop.example",
    );
    expect(markup).toContain("Continue");
    expect(markup).toContain("Decline");
    expect(answer).not.toHaveBeenCalled();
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

  it("says a cancel in setup locks nothing, without driver wording", () => {
    const { markup } = review(
      {
        cmd: "cancel_swap",
        args: { swap_id: "swap-1", disable_auto_resume: true },
      } as WebsiteControl["command"],
      true,
    );

    expect(markup).toContain("Cancel this swap?");
    expect(markup).toContain("No Bitcoin was locked.");
    expect(markup).toContain("Keep swap");
    expect(markup).toContain("Cancel swap");
    expect(markup).not.toContain("driver");
    expect(markup).not.toContain("Automatic resume");
  });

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
