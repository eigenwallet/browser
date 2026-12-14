// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { send, type Message } from "./api";
import { healthReport } from "./health";
import HealthReview from "./HealthReview";

vi.mock("./api", () => ({ send: vi.fn() }));
vi.mock("./health", () => ({ healthReport: vi.fn() }));

const request: Message = {
  id: 17,
  role: "developer",
  kind: "request",
  body: "Share a health report?",
  created: 123,
  reply: null,
  size: null,
};
const snapshot = JSON.stringify({ engine: { phase: "ready" } }, null, 2);
const onSent = vi.fn();
const onClose = vi.fn();
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  vi.mocked(healthReport).mockResolvedValue(snapshot);
});

afterEach(() => {
  act(() => root.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function review(message?: Message) {
  await act(async () => {
    root.render(
      <HealthReview
        peerId="peer"
        request={message}
        onSent={onSent}
        onClose={onClose}
      />,
    );
  });
}

function button(label: string) {
  const match = Array.from(document.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  );
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}

it("keeps a requested report local through preview and cancellation", async () => {
  await review(request);
  expect(document.querySelector("pre")?.textContent).toBe(snapshot);
  expect(send).not.toHaveBeenCalled();
  await act(async () => button("Cancel").click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(onSent).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("sends only the approved snapshot as a reply to the request", async () => {
  await review(request);
  vi.mocked(healthReport).mockResolvedValue("changed state");
  await act(async () => button("Send report").click());
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith("peer", "report", snapshot, request.id);
  expect(onSent).toHaveBeenCalledOnce();
});

it("blocks sending when preparation fails and hides the raw error", async () => {
  vi.mocked(healthReport).mockRejectedValueOnce(new Error("private details"));
  await review();
  expect(button("Send report").disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Could not prepare the health report.",
  );
  expect(send).not.toHaveBeenCalled();
});

it("keeps the preview after a failed send without retrying automatically", async () => {
  vi.mocked(send).mockRejectedValueOnce(new Error("private details"));
  await review();
  await act(async () => button("Send report").click());
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith("peer", "report", snapshot, undefined);
  expect(document.querySelector("pre")?.textContent).toBe(snapshot);
  expect(document.body.textContent).not.toContain("private details");
  expect(onSent).not.toHaveBeenCalled();
});
