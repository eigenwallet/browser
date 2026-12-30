// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { setWebsiteAccess } from "./websiteAccess";

afterEach(() => vi.unstubAllGlobals());

const site = { origin: "https://swap.test", standard: true };

function stubBrowser(answer: unknown) {
  const sendMessage = vi.fn(async () => answer);
  vi.stubGlobal("browser", {
    runtime: { sendMessage },
    permissions: { request: vi.fn(async () => true) },
  });
  return sendMessage;
}

it("reports the swap site switched when the wallet says so", async () => {
  const sendMessage = stubBrowser({ ok: true });
  await expect(setWebsiteAccess(site, true)).resolves.toBeUndefined();
  expect(sendMessage).toHaveBeenCalledWith({
    type: "moksha-set-site",
    origin: site.origin,
    enabled: true,
  });
});

it("fails when nothing answered", async () => {
  stubBrowser(undefined);
  await expect(setWebsiteAccess(site, true)).rejects.toThrow(
    "The wallet did not answer",
  );
});

it("fails when something answered without saying it was done", async () => {
  stubBrowser({ ok: false });
  await expect(setWebsiteAccess(site, false)).rejects.toThrow(
    "The wallet did not answer",
  );
});
