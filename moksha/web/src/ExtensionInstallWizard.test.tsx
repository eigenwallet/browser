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
  const steps = [...container.querySelectorAll<HTMLElement>("[data-testid=install-step]")];
  expect(steps).toHaveLength(3);
  const current = () => {
    const visible = steps.filter((step) => !step.hasAttribute("inert"));
    expect(visible).toHaveLength(1);
    return visible[0];
  };
  expect(current().textContent).toContain("never gets access to your keys");
  const docs = () => current().querySelector<HTMLAnchorElement>("a[target=_blank]")!.href;
  expect(docs()).toBe("https://firefox.docs.eigenwallet.org/install");
  const link = container.querySelector<HTMLAnchorElement>(`a[href="./wallet.xpi"]`)!;
  expect(link.getAttribute("href")).toBe("./wallet.xpi");
  expect(link.hasAttribute("download")).toBe(!signed);
  link.addEventListener("click", (event) => event.preventDefault());
  await act(async () => link.click());
  expect(current().textContent).toContain(signed ? "Continue to Installation" : "xpinstall.signatures.required");
  expect(container.textContent).not.toContain("Load Temporary Add-on");
  const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
  await act(async () => button("Continue").click());
  expect(reconnectExtension).toHaveBeenCalledOnce();
  expect(current().textContent).toContain("This page will now connect");
  expect(docs()).toBe("https://firefox.docs.eigenwallet.org/private-windows");
  await act(async () => button("Back").click());
  expect(current().textContent).toContain("Install permanently");
});

it("names both builds and the update action while keeping the same steps", async () => {
  const update = { installed: "v0.9.9 (e7aeac447a1c)", expected: "v0.9.10 (346b3f1bb43b)" };
  await act(async () => root.render(<ExtensionInstallWizard file="wallet.xpi" signed update={update} />));
  const step = container.querySelector("[data-testid=install-step]:not([inert])")!.textContent;
  expect(step).toContain("You have v0.9.9 (e7aeac447a1c) installed");
  expect(step).toContain("This site needs v0.9.10 (346b3f1bb43b)");
  expect(container.querySelector(`a[href="./wallet.xpi"]`)!.textContent).toBe("Update extension");
  expect(container.querySelector("[aria-label]")!.getAttribute("aria-label")).toBe("Step 1 of 3: Get extension");
});
