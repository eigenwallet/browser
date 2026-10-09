import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MakerRedialCountdownView } from "./MakerRedialCountdown";

describe("MakerRedialCountdown", () => {
  it("renders the wait until the scheduler's next attempt", () => {
    const markup = renderToStaticMarkup(
      <MakerRedialCountdownView secondsLeft={4} onRetry={() => {}} />,
    );

    expect(markup).toContain('data-testid="maker-redial-countdown"');
    expect(markup).toContain("Maker offline — retrying connection in 4s");
    expect(markup).toContain("Retry now");
  });

  it("keeps the same retry surface when the deadline has elapsed", () => {
    const markup = renderToStaticMarkup(
      <MakerRedialCountdownView secondsLeft={0} onRetry={() => {}} />,
    );

    expect(markup).toContain(
      "Maker offline — waiting for the next connection attempt",
    );
    expect(markup).not.toContain("retrying connection");
    expect(markup).toContain('data-testid="maker-redial-countdown"');
    expect(markup).toContain("Retry now");
  });
});
