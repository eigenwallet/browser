import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WebsiteControlReview } from "./WebsiteControlDialog";

vi.mock("@/engine-client/engine", () => ({}));

describe("WebsiteControlReview", () => {
  it.each([
    [true, true, "No Bitcoin was locked."],
    [false, true, "Automatic resume will also be disabled."],
    [false, false, "Automatic resume remains enabled."],
  ])(
    "explains what a cancel does (stops before lock: %s, disable resume: %s)",
    (stopsBeforeLock, disable_auto_resume, consequence) => {
      const answer = vi.fn();
      const markup = renderToStaticMarkup(
        <WebsiteControlReview
          request={{
            id: "review",
            origin: "https://shop.example",
            command: {
              cmd: "cancel_swap",
              args: { swap_id: "swap-1", disable_auto_resume },
            },
          }}
          respond={answer}
          stopsBeforeLock={stopsBeforeLock}
          error={null}
        />,
      );

      expect(markup).toContain(consequence);
      expect(markup.includes("driver")).toBe(!stopsBeforeLock);
      expect(markup.includes("Automatic resume")).toBe(!stopsBeforeLock);
    },
  );
});
