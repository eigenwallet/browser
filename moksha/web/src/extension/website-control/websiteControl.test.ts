import { expect, it, vi } from "vitest";
import { PRIVATE_ENGINE_ERROR, publicEngineError } from "@/state/extensionProtocol";
import {
  answerWebsiteControl,
  approveWebsiteControl,
  endWebsiteControl,
} from "./websiteControl";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import type { WebsiteControlRequest } from "@/protocol/websiteRequests";

let shown: WebsiteControlRequest | null = null;
const show = (request: WebsiteControlRequest | null) => {
  shown = request;
};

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
    show,
  );
  const { id } = shown!;
  expect(() => answerWebsiteControl("stale", true)).toThrow(
    "no longer waiting",
  );
  answerWebsiteControl(id, true);
  await review;
  expect(focus).toHaveBeenCalledOnce();
  expect(shown).toBeNull();
  expect(() => answerWebsiteControl(id, true)).toThrow("no longer waiting");
});

it("tells the website why a review did not allow its request", async () => {
  vi.useFakeTimers();
  try {
    const declined = approveWebsiteControl(
      "https://site.test",
      command,
      new AbortController().signal,
      async () => undefined,
      show,
    );
    await Promise.resolve();
    answerWebsiteControl(shown!.id, false);
    await expect(declined).rejects.toThrow(
      new WebsiteRequestRefused(
        "You did not allow this website to resume a swap in the wallet extension.",
      ),
    );

    const expired = approveWebsiteControl(
      "https://site.test",
      command,
      new AbortController().signal,
      async () => undefined,
      show,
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

it("ends a held review when the engine stops, with no reason for the website", async () => {
  const review = approveWebsiteControl(
    "https://site.test",
    command,
    new AbortController().signal,
    async () => undefined,
    show,
  );
  await Promise.resolve();
  expect(shown).not.toBeNull();

  endWebsiteControl();

  const error = await review.catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(WebsiteRequestRefused);
  expect(publicEngineError(String(error))).toBe(PRIVATE_ENGINE_ERROR);
  expect(shown).toBeNull();
});

it("refuses a second review while one is held, and ends nothing without one", async () => {
  endWebsiteControl();
  const review = approveWebsiteControl(
    "https://site.test",
    command,
    new AbortController().signal,
    async () => undefined,
    show,
  );
  await expect(
    approveWebsiteControl(
      "https://site.test",
      command,
      new AbortController().signal,
      async () => undefined,
      show,
    ),
  ).rejects.toThrow("reviewing another website request");
  const { id } = shown!;
  answerWebsiteControl(id, true);
  await review;
  expect(shown).toBeNull();
});
