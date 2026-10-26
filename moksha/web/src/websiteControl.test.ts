import { afterEach, expect, it, vi } from "vitest";
import {
  answerWebsiteControl,
  approveWebsiteControl,
  websiteControlReceived,
  websiteControlSnapshot,
  WebsiteRequestRefused,
} from "./websiteControl";

afterEach(() => websiteControlReceived(null, async () => {}));

const command = {
  cmd: "resume_swap" as const,
  args: { swap_id: "swap", monero_nodes: [] },
};

it("answers only the review the background page is waiting on, by its ID", async () => {
  const focus = vi.fn(async () => undefined);
  const review = approveWebsiteControl(
    "https://site.test",
    command,
    new AbortController().signal,
    focus,
  );
  const { id } = websiteControlSnapshot()!;
  expect(() => answerWebsiteControl("stale", true)).toThrow(
    "no longer waiting",
  );
  answerWebsiteControl(id, true);
  await review;
  expect(focus).toHaveBeenCalledOnce();
  expect(websiteControlSnapshot()).toBeNull();
  expect(() => answerWebsiteControl(id, true)).toThrow("no longer waiting");
});

it("gives a wallet tab a copy whose answer goes to the owner", async () => {
  const answer = vi.fn(async () => {});
  const request = { id: "review", origin: "https://site.test", command };
  websiteControlReceived(request, answer);
  const copy = websiteControlSnapshot();
  websiteControlReceived({ ...request }, answer);
  expect(websiteControlSnapshot()).toBe(copy);
  await copy!.answer(false);
  expect(answer).toHaveBeenCalledWith("review", false);
  websiteControlReceived(null, answer);
  expect(websiteControlSnapshot()).toBeNull();
});

it("tells the website why a review did not allow its request", async () => {
  vi.useFakeTimers();
  try {
    const start = { ...command, cmd: "start_swap" as const } as never;
    const declined = approveWebsiteControl(
      "https://site.test",
      start,
      new AbortController().signal,
      async () => undefined,
    );
    await Promise.resolve();
    answerWebsiteControl(websiteControlSnapshot()!.id, false);
    await expect(declined).rejects.toThrow(
      new WebsiteRequestRefused(
        "You did not allow this website to start a swap in the wallet extension.",
      ),
    );

    const expired = approveWebsiteControl(
      "https://site.test",
      command,
      new AbortController().signal,
      async () => undefined,
    );
    const rejection = expect(expired).rejects.toBeInstanceOf(
      WebsiteRequestRefused,
    );
    await vi.advanceTimersByTimeAsync(120_000);
    await rejection;
    await expect(expired).rejects.toThrow("got no answer within 2 minutes");
  } finally {
    vi.useRealTimers();
  }
});
