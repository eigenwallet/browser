import { SwapDriverKind, SwapDriverPhase } from "gui-shared/models";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserStartFlow, BrowserSwapDriver } from "./browserSwapsSlice";
import { cancelQuestions, type PromptQuestionState } from "./promptQuestions";
import {
  approveWebsiteControl,
  websiteControlSnapshot,
  WebsiteRequestRefused,
} from "./websiteControl";
import {
  awaitWebsiteStart,
  confirmWebsiteStart,
  websiteStartSnapshot,
} from "./websiteStart";

const settled = () => new Promise((resolve) => setTimeout(resolve));

afterEach(async () => {
  await websiteControlSnapshot()?.answer(false);
  const start = websiteStartSnapshot();
  if (start !== null && start.step !== "starting") await start.close();
  await settled();
});

const details = {
  btc_lock_amount: 100_000,
  btc_network_fee: 1_000,
  xmr_receive_amount: 2_000_000_000_000,
  monero_receive_pool: [],
  swap_id: "offered-swap",
  btc_amnesty_amount: 0,
  has_full_refund_signature: true,
  cancel_timelock: 20,
  punish_timelock: 40,
};

function offer(answer?: boolean): BrowserStartFlow {
  return {
    swap_id: "offered-swap",
    request: {
      flow_id: "offered-flow",
      request_id: "offer",
      step: {
        type: "Approve",
        content: { details, context: {}, expiration_ts: 1, answer },
      },
      answered: answer !== undefined,
    },
  };
}

function setup(): BrowserStartFlow {
  return {
    swap_id: "setup-swap",
    request: {
      flow_id: "setup-flow",
      step: { type: "Starting", content: { swap_id: "setup-swap" } },
      answered: false,
    },
  };
}

function engineAnswers(sent: string[] = []) {
  return {
    sent: (id: string) => sent.includes(id),
    declineOffer: vi.fn(async (_requestId: string) => {}),
    cancelSetup: vi.fn(async (_swapId: string) => {}),
  };
}

function questions(
  flows: BrowserStartFlow[],
  drivers: Record<string, BrowserSwapDriver> = {},
  engineRunning = true,
): PromptQuestionState {
  return {
    review: websiteControlSnapshot(),
    start: websiteStartSnapshot(),
    swaps: {
      startFlows: Object.fromEntries(
        flows.map((flow) => [flow.request.flow_id, flow]),
      ),
      drivers,
    },
    engineRunning,
  };
}

function review() {
  const result = approveWebsiteControl(
    "https://site.test",
    { cmd: "resume_swap", args: { swap_id: "swap", monero_nodes: [] } },
    new AbortController().signal,
    async () => {},
  );
  result.catch(() => {});
  return result;
}

function held() {
  const start = vi.fn(async (_addresses: string) => {});
  const result = awaitWebsiteStart({
    origin: "https://site.test",
    lockSats: 1_000,
    funded: () => false,
    checkAmount: () => {},
    addresses: () => "addresses",
    start,
    subscribe: () => () => {},
    signal: new AbortController().signal,
    focus: async () => {},
    refused: (message) => new WebsiteRequestRefused(message),
  });
  result.catch(() => {});
  return { result, start };
}

it("declines a website's review, and the website reads why", async () => {
  const result = review();
  await settled();
  const answers = engineAnswers();

  await cancelQuestions(questions([]), answers);

  await expect(result).rejects.toThrow(
    new WebsiteRequestRefused(
      "You did not allow this website to resume a swap in the wallet extension.",
    ),
  );
  expect(websiteControlSnapshot()).toBeNull();
  expect(answers.declineOffer).not.toHaveBeenCalled();
});

it.each(["details", "deposit"] as const)(
  "closes a website's held swap at its %s step, and the website reads why",
  async (step) => {
    const { result, start } = held();
    await settled();
    if (step === "deposit") {
      confirmWebsiteStart(websiteStartSnapshot()!.id);
      await settled();
    }
    expect(websiteStartSnapshot()?.step).toBe(step);

    await cancelQuestions(questions([]), engineAnswers());

    await expect(result).rejects.toThrow(
      new WebsiteRequestRefused(
        "You closed the swap in the wallet extension, so this website did not start it.",
      ),
    );
    expect(websiteStartSnapshot()).toBeNull();
    expect(start).not.toHaveBeenCalled();
  },
);

it("declines a waiting offer once, so no Bitcoin locks", async () => {
  const answers = engineAnswers();

  await cancelQuestions(questions([offer()]), answers);

  expect(answers.declineOffer.mock.calls).toEqual([["offer"]]);
  expect(answers.cancelSetup).not.toHaveBeenCalled();
});

it.each([true, false])(
  "leaves an offer that already has the answer %s",
  async (answer) => {
    const answers = engineAnswers();
    await cancelQuestions(questions([offer(answer)]), answers);
    expect(answers.declineOffer).not.toHaveBeenCalled();
  },
);

it("keeps an answer that is on its way as the only answer", async () => {
  const answers = engineAnswers(["offer", "setup-swap"]);

  await cancelQuestions(questions([offer(), setup()]), answers);

  expect(answers.declineOffer).not.toHaveBeenCalled();
  expect(answers.cancelSetup).not.toHaveBeenCalled();
});

it("cancels a swap in setup, unless it is already stopping", async () => {
  const answers = engineAnswers();
  await cancelQuestions(questions([setup()]), answers);
  expect(answers.cancelSetup.mock.calls).toEqual([["setup-swap"]]);

  const stopping = engineAnswers();
  await cancelQuestions(
    questions([setup()], {
      "setup-swap": {
        kind: SwapDriverKind.Start,
        flow_id: "setup-flow",
        phase: SwapDriverPhase.Stopping,
        terminal: null,
      },
    }),
    stopping,
  );
  expect(stopping.cancelSetup).not.toHaveBeenCalled();
});

it("leaves a website's swap that the engine already has to the engine", async () => {
  const { start } = held();
  await settled();
  confirmWebsiteStart(websiteStartSnapshot()!.id);
  const snapshot = websiteStartSnapshot()!;
  const starting = { ...snapshot, step: "starting" as const };
  const close = vi.spyOn(starting, "close");

  await cancelQuestions(
    { ...questions([setup()]), start: starting },
    engineAnswers(),
  );

  expect(close).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("ends every question that waits in one window, each once", async () => {
  const control = review();
  const { result } = held();
  await settled();
  const answers = engineAnswers();

  await cancelQuestions(questions([offer(), setup()]), answers);

  await expect(control).rejects.toThrow("did not allow");
  await expect(result).rejects.toThrow("You closed the swap");
  expect(answers.declineOffer).toHaveBeenCalledOnce();
  expect(answers.cancelSetup).toHaveBeenCalledOnce();
});

it("asks a stopped engine nothing, but still tells the website", async () => {
  const { result } = held();
  await settled();
  const answers = engineAnswers();

  await cancelQuestions(questions([offer(), setup()], {}, false), answers);

  await expect(result).rejects.toThrow("You closed the swap");
  expect(answers.declineOffer).not.toHaveBeenCalled();
  expect(answers.cancelSetup).not.toHaveBeenCalled();
});

it("ends the other questions when one cancel fails, and reports the failure", async () => {
  const { result } = held();
  await settled();
  const answers = engineAnswers();
  answers.declineOffer.mockRejectedValue(new Error("engine refused"));

  await expect(
    cancelQuestions(questions([offer(), setup()]), answers),
  ).rejects.toThrow("engine refused");

  await expect(result).rejects.toThrow("You closed the swap");
  expect(answers.cancelSetup).toHaveBeenCalledOnce();
});
