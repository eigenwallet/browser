import { afterEach, expect, it, vi } from "vitest";
import { isBackgroundView } from "@/extension/platform/extensionRole";

const startExtensionOwner = vi.hoisted(() => vi.fn());
const installBackground = vi.hoisted(() => vi.fn());
vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  extensionRole: "rejected",
}));
vi.mock("./engineOwner", () => ({
  promptPending: vi.fn(),
  promptQuestionsWaiting: vi.fn(),
  cancelPromptQuestions: vi.fn(),
  startExtensionOwner,
}));
vi.mock("../../firefox/background", () => ({
  installBackground,
  openMoksha: vi.fn(),
  openPrompt: vi.fn(),
  setPromptQuestions: vi.fn(),
}));
vi.mock("virtual:moksha-site-config", () => ({
  default: {
    network: "testnet",
    development: false,
    siteMatches: [],
    standardOrigins: [],
    defaultOrigins: [],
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

it("starts nothing when background.html is opened manually in a tab", async () => {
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
