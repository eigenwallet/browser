// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFirstLook } from "./useFirstLook";

let observers: { see: (ratio: number) => void; disconnect: () => void }[];
beforeEach(() => {
  observers = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly report: (
          entries: { intersectionRatio: number }[],
        ) => void,
      ) {
        observers.push(this);
      }
      see(ratio: number) {
        this.report([{ intersectionRatio: ratio }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Watched({ onLook }: { onLook: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFirstLook(ref, onLook);
  return <div ref={ref} />;
}

it("calls the newest callback once, and a new callback does not start the watch again", async () => {
  const first = vi.fn();
  const second = vi.fn();
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Watched onLook={first} />));
  await act(async () => root.render(<Watched onLook={second} />));
  expect(observers).toHaveLength(1);

  await act(async () => {
    observers[0].see(1);
    window.dispatchEvent(new Event("pointerdown"));
  });
  window.dispatchEvent(new Event("pointerdown"));

  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
