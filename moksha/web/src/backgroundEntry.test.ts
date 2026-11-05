import { afterEach, expect, it, vi } from "vitest";
import { isBackgroundView } from "./extensionRole";

const role = vi.hoisted(() => ({ value: "owner" as string }));
const startExtensionOwner = vi.hoisted(() => vi.fn(async () => ({})));
const installBackground = vi.hoisted(() => vi.fn());
vi.mock("./extensionRole", async (original) => ({
  ...(await original<typeof import("./extensionRole")>()),
  get extensionRole() {
    return role.value;
  },
}));
const promptPending = vi.hoisted(() => vi.fn());
const cancelPromptQuestions = vi.hoisted(() => vi.fn());
const setPromptQuestions = vi.hoisted(() => vi.fn());
vi.mock("./engine", () => ({
  promptPending,
  cancelPromptQuestions,
  startExtensionOwner,
}));
vi.mock("../firefox/background", () => ({
  installBackground,
  openMoksha: vi.fn(),
  openPrompt: vi.fn(),
  setPromptQuestions,
}));
vi.mock("virtual:moksha-site-config", () => ({
  default: {
    network: "testnet",
    development: false,
    siteMatches: [],
    standardOrigins: [],
    defaultSites: [],
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

it("recognises only the browser's own background view", () => {
  const view = {};
  expect(
    isBackgroundView({ extension: { getBackgroundPage: () => view } }, view),
  ).toBe(true);
  expect(
    isBackgroundView({ extension: { getBackgroundPage: () => ({}) } }, view),
  ).toBe(false);
  expect(
    isBackgroundView({ extension: { getBackgroundPage: () => null } }, view),
  ).toBe(false);
  expect(isBackgroundView(undefined, view)).toBe(false);
});

it("starts the engine and site access only in the background view", async () => {
  role.value = "owner";
  vi.stubGlobal("document", { body: { textContent: "" } });
  vi.stubGlobal("browser", {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      onMessage: { addListener: vi.fn() },
    },
  });
  await import("./background");
  await vi.waitFor(() => expect(startExtensionOwner).toHaveBeenCalledOnce());
  expect(setPromptQuestions).toHaveBeenCalledWith({
    pending: promptPending,
    cancel: cancelPromptQuestions,
  });
  expect(installBackground).toHaveBeenCalledWith(
    expect.objectContaining({
      network: "testnet",
      websites: expect.any(Promise),
    }),
  );
});

it("starts nothing when background.html is opened manually in a tab", async () => {
  role.value = "rejected";
  const body = { textContent: "" };
  vi.stubGlobal("document", { body });
  const addListener = vi.fn();
  vi.stubGlobal("browser", { runtime: { onMessage: { addListener } } });
  await expect(import("./background")).rejects.toThrow(
    "not the extension's background view",
  );
  expect(startExtensionOwner).not.toHaveBeenCalled();
  expect(installBackground).not.toHaveBeenCalled();
  expect(addListener).not.toHaveBeenCalled();
  expect(body.textContent).toContain("cannot be opened in a tab");
});
