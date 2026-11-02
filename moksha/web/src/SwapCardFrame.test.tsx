import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SwapCardFrame from "./SwapCardFrame";

describe("SwapCardFrame", () => {
  it("keeps the header's actions and leaves the body to the card while collapsed", () => {
    const markup = renderToStaticMarkup(
      <SwapCardFrame
        swapId="collapsed-swap"
        collapsed
        onCollapsedChange={() => {}}
        identityAction={<button aria-label="Show swap details">info</button>}
        headerAction={<button aria-label="Suspend swap">suspend</button>}
      >
        <span>card body</span>
      </SwapCardFrame>,
    );

    expect(markup).toContain("Swap: colla");
    expect(markup).not.toContain(">collapsed-swap<");
    expect(markup).toContain('aria-label="Show swap details"');
    expect(markup).toContain('aria-label="Expand swap"');
    expect(markup).toContain('aria-label="Suspend swap"');
    expect(markup.indexOf('aria-label="Suspend swap"')).toBeLessThan(
      markup.indexOf('aria-label="Expand swap"'),
    );
    expect(markup).toContain("card body");
  });

  it("has no collapse control without a change handler", () => {
    const markup = renderToStaticMarkup(
      <SwapCardFrame
        swapId="popup-swap"
        headerAction={<button aria-label="Cancel swap">cancel</button>}
      >
        <span>swap details</span>
      </SwapCardFrame>,
    );

    expect(markup).toContain("swap details");
    expect(markup).toContain('aria-label="Cancel swap"');
    expect(markup).not.toContain('aria-label="Collapse swap"');
    expect(markup).not.toContain('aria-label="Expand swap"');
  });

  it("shows the details and collapse control while expanded", () => {
    const markup = renderToStaticMarkup(
      <SwapCardFrame
        swapId="expanded-swap"
        collapsed={false}
        onCollapsedChange={() => {}}
        headerAction={<button aria-label="Suspend swap">suspend</button>}
      >
        <span>swap details</span>
      </SwapCardFrame>,
    );

    expect(markup).toContain("Swap: expan");
    expect(markup).toContain("Copy full swap ID expanded-swap");
    expect(markup).toContain('aria-label="Suspend swap"');
    expect(markup).toContain('aria-label="Collapse swap"');
    expect(markup.indexOf('aria-label="Suspend swap"')).toBeLessThan(
      markup.indexOf('aria-label="Collapse swap"'),
    );
    expect(markup).toContain("swap details");
  });
});
