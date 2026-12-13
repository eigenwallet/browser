// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allowChat, history, send, type Message } from "./api";
import { healthReport } from "./health";
import SupportChat from "./SupportChat";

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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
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
  const container = document.createElement("div");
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
  expect(allowChat).not.toHaveBeenCalled();
  vi.mocked(allowChat).mockResolvedValueOnce(false);
  await click("Connect to support");
  await advance(60000);
  expect(history).not.toHaveBeenCalled();

  await click("Connect to support");
  expect(history).toHaveBeenCalledWith(0);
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
  expect(send).toHaveBeenCalledWith("text", "Swap stalled");
  expect(composer().value).toBe("");
  expect(stored["moksha:support:draft"]).toBe("");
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
  expect(send).toHaveBeenCalledWith("report", '{"engine":"ready"}', request.id);
  expect(document.body.textContent).not.toContain("Review health report");
});
