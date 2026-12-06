import { expect, it } from "vitest";
import { documentRole, isBackgroundView } from "@/extension/platform/extensionRole";

it.each([
  ["/widget.html", true, false, "widget"],
  ["/widget.html", false, false, "rejected"],
  ["/index.html", false, false, "ui"],
  ["/index.html", true, false, "rejected"],
  ["/background.html", false, true, "owner"],
  ["/background.html", false, false, "rejected"],
  ["/background.html", true, false, "rejected"],
] as const)("%s framed=%s background=%s is %s", (path, framed, view, role) => {
  expect(documentRole(path, framed, view)).toBe(role);
});

it("takes the background view from the browser, never from the address", () => {
  const view = {};
  const api = (page: unknown) => ({
    extension: { getBackgroundPage: () => page },
  });
  expect(isBackgroundView(api(view), view)).toBe(true);
  expect(isBackgroundView(api({}), view)).toBe(false);
  expect(isBackgroundView(api(null), view)).toBe(false);
  expect(isBackgroundView(undefined, view)).toBe(false);
});
