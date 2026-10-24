// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ExtensionInstallWizard from "./ExtensionInstallWizard";
import { reconnectExtension } from "./extensionTransport";
vi.mock("./extensionTransport", () => ({ reconnectExtension: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it.each([false, true])("guides a permanent install (signed: %s) without assuming a connection", async (signed) => {
  await act(async () => root.render(<ExtensionInstallWizard file="wallet.xpi" signed={signed} />));
  expect(container.textContent).toContain("atomic.orangefren.com");
  const link = container.querySelector("a")!;
  expect(link.getAttribute("href")).toBe("./wallet.xpi");
  expect(link.hasAttribute("download")).toBe(!signed);
  link.addEventListener("click", (event) => event.preventDefault());
  await act(async () => link.click());
  expect(container.textContent).toContain(signed ? "Continue to Installation" : "xpinstall.signatures.required");
  expect(container.textContent).not.toContain("Load Temporary Add-on");
  const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
  await act(async () => button("Continue").click());
  expect(reconnectExtension).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("This page connects automatically");
  expect(container.textContent).toContain("Run in Private Windows");
  await act(async () => button("Back").click());
  expect(container.textContent).toContain("Install permanently");
});
