// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allowChat, history, send, type Message } from "./api";
import { healthReport } from "./health";
import SupportChat from "./SupportChat";

let peer: string | null;
vi.mock("@/state/store", () => ({
  useBrowserSelector: () => (peer ? { peer_id: peer } : null),
}));
vi.mock("@/state/walletSlice", () => ({ selectWallet: vi.fn() }));
vi.mock("@/engine-client/supportPeer", () => ({
  supportPeerId: async () => peer,
}));
vi.mock("./api", () => ({
  allowChat: vi.fn(),
  history: vi.fn(),
  send: vi.fn(),
  upload: vi.fn(),
}));
vi.mock("./health", () => ({ healthReport: vi.fn() }));
vi.mock("@/engine-client/logArchive", () => ({ localLogArchive: vi.fn() }));
vi.mock("@/shared/lib/extensionApi", () => ({
  extensionApi: () => ({
    storage: {
      local: {
        get: async () => ({ ...stored }),
        set: async (values: Record<string, unknown>) => {
          Object.assign(stored, values);
        },
      },
    },
  }),
}));

const request: Message = {
  id: 17,
  role: "developer",
  kind: "request",
  body: "Can you share a health report?",
  created: 123,
  reply: null,
  size: null,
};
let stored: Record<string, unknown>;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  peer = "alice";
  stored = {};
  vi.mocked(allowChat).mockResolvedValue(true);
  vi.mocked(history).mockResolvedValue([]);
  vi.mocked(healthReport).mockResolvedValue('{"engine":"ready"}');
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function openChat() {
  container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(<SupportChat />));
  const launcher = container.querySelector("button");
  if (!launcher) throw new Error("Missing chat launcher");
  await act(async () => launcher.click());
}

async function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (element) =>
      element.textContent === label ||
      element.getAttribute("aria-label") === label,
  );
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => button.click());
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function composer() {
  const field = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Message"]',
  );
  if (!field) throw new Error("Missing message composer");
  return field;
}

it("waits for consent and stops polling after pause across reloads", async () => {
  await openChat();
  expect(document.body.textContent).toContain("alice");
  expect(document.body.textContent).toContain("link this chat to your swaps");
  expect(allowChat).not.toHaveBeenCalled();
  vi.mocked(allowChat).mockResolvedValueOnce(false);
  await click("Connect to support");
  await advance(60000);
  expect(history).not.toHaveBeenCalled();

  await click("Connect to support");
  expect(history).toHaveBeenCalledWith("alice", 0, expect.any(AbortSignal));
  await advance(5000);
  expect(history).toHaveBeenCalledTimes(2);
  await click("Pause");
  await advance(60000);
  act(() => root.unmount());
  await openChat();
  expect(history).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Connect to support");
});

it("restores an unsent draft and clears it after delivery", async () => {
  await openChat();
  await click("Connect to support");
  const field = composer();
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(field, "Swap stalled");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => root.unmount());
  await openChat();
  expect(composer().value).toBe("Swap stalled");
  expect(send).not.toHaveBeenCalled();
  await click("Send message");
  expect(send).toHaveBeenCalledWith("alice", "text", "Swap stalled");
  expect(composer().value).toBe("");
  expect(stored["moksha:support:alice:draft"]).toBe("");
});

it("previews a pending request locally and sends only the decline", async () => {
  vi.mocked(history).mockResolvedValueOnce([request]);
  await openChat();
  await click("Connect to support");
  expect(healthReport).not.toHaveBeenCalled();
  await click("Review health report");
  expect(document.querySelector("pre")?.textContent).toBe('{"engine":"ready"}');
  await click("Cancel");
  expect(send).not.toHaveBeenCalled();
  await click("Decline");
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(
    "alice",
    "decline",
    "Health report declined",
    request.id,
  );
  expect(document.body.textContent).not.toContain("Review health report");
});

it("sends the approved preview as a reply and retires the request", async () => {
  vi.mocked(history).mockResolvedValueOnce([request]);
  await openChat();
  await click("Connect to support");
  await click("Review health report");
  await click("Send report");
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(
    "alice",
    "report",
    '{"engine":"ready"}',
    request.id,
  );
  expect(document.body.textContent).not.toContain("Review health report");
});

it("drops previews and polling on wallet changes and isolates consent, drafts and read positions", async () => {
  stored = {
    "moksha:support:enabled": true,
    "moksha:support:alice:draft": "private",
  };
  vi.mocked(history).mockResolvedValueOnce([request]);
  await openChat();
  expect(history).not.toHaveBeenCalled();
  await click("Connect to support");
  expect(composer().value).toBe("private");
  expect(stored["moksha:support:alice:read"]).toBe(request.id);
  await click("Review health report");
  const signal = vi.mocked(history).mock.calls[0][2];
  peer = null;
  await act(async () => root.render(<SupportChat />));
  expect(signal.aborted).toBe(true);
  expect(container.querySelector("button")).toBeNull();
  expect(document.querySelector("pre")).toBeNull();
  peer = "bob";
  await act(async () => root.render(<SupportChat />));
  await act(async () => container.querySelector("button")?.click());
  await advance(60000);
  expect(history).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("bob");
  await click("Connect to support");
  expect(history).toHaveBeenLastCalledWith("bob", 0, expect.any(AbortSignal));
  expect(composer().value).toBe("");
  expect(stored["moksha:support:bob:read"]).toBeUndefined();
  expect(document.body.textContent).not.toContain(request.body);
});

it("discards consent if the wallet changes during the Firefox prompt", async () => {
  await openChat();
  vi.mocked(allowChat).mockImplementationOnce(async () => {
    peer = "bob";
    return true;
  });
  await click("Connect to support");
  expect(stored).toEqual({});
  expect(history).not.toHaveBeenCalled();
});
