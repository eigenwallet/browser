import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SwapSetupFailureMessage } from "./SwapSetupFailureDialog";

describe("SwapSetupFailureMessage", () => {
  it("shows the setup error and asks the user to retry", () => {
    const markup = renderToStaticMarkup(
      <SwapSetupFailureMessage
        error="Cannot start a second swap while swap first-swap is still being initiated"
      />,
    );

    expect(markup).toContain("Cannot start a second swap");
    expect(markup).toContain("Please try again.");
  });
});
