// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { FONT_WAIT_MS, loadFonts } from "./Shell";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fontsThatLoad(load: () => Promise<FontFace[]>) {
  vi.stubGlobal("document", Object.assign(document, { fonts: { load } }));
}

it("lets the page start when a font fails to load", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  fontsThatLoad(() => Promise.reject(new Error("The font server failed")));
  await expect(loadFonts()).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
});

it("lets the page start after a short wait when a font never loads", async () => {
  vi.useFakeTimers();
  fontsThatLoad(() => new Promise<FontFace[]>(() => {}));
  let done = false;
  void loadFonts().then(() => (done = true));
  await vi.advanceTimersByTimeAsync(FONT_WAIT_MS - 1);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toBe(true);
});

it("stops its wait when the fonts load first", async () => {
  vi.useFakeTimers();
  fontsThatLoad(async () => []);
  await loadFonts();
  expect(vi.getTimerCount()).toBe(0);
});
