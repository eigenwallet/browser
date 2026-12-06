import { SwapDriverKind, SwapDriverPhase } from "gui-shared/models";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserStartFlow, BrowserSwapDriver } from "@/state/swapsSlice";
import {
  cancelQuestions,
  siteQuestions,
  visibleQuestionIds,
  waitingQuestionIds,
  type PromptQuestionState,
} from "./promptQuestions";
import {
  awaitWebsiteStart,
  closeWebsiteStart,
  confirmWebsiteStart,
} from "./websiteStart";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import type { WebsiteStartRequest } from "@/protocol/websiteRequests";

const settled = () => new Promise((resolve) => setTimeout(resolve));

let shownStart: WebsiteStartRequest | null = null;

afterEach(async () => {
  if (shownStart !== null && shownStart.step !== "starting")
    closeWebsiteStart(shownStart.id);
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
    closeStart: vi.fn(async (id: string) => closeWebsiteStart(id)),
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
    start: shownStart,
    swaps: {
      startFlows: Object.fromEntries(
        flows.map((flow) => [flow.request.flow_id, flow]),
      ),
      drivers,
    },
    engineRunning,
  };
}

function closeAll(
  state: PromptQuestionState,
  answers: ReturnType<typeof engineAnswers>,
) {
  const shown = [state.start?.id, "offer", "setup-swap"];
  return cancelQuestions(state, answers, (question) =>
    shown.includes(question.id),
  );
}

function held() {
  const start = vi.fn(async (_addresses: string) => {});
  const result = awaitWebsiteStart({
    origin: "https://site.test",
    privateWindow: false,
    maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
    enteredSats: 1_000,
    funded: () => false,
    checkAmount: () => {},
    addresses: () => "addresses",
    start,
    subscribe: () => () => {},
    signal: new AbortController().signal,
    focus: async () => {},
    busy: () => false,
    refused: (message) => new WebsiteRequestRefused(message),
    show: (request) => {
      shownStart = request;
    },
  });
  result.catch(() => {});
  return { result, start };
}

it.each([true, false])(
  "leaves an offer that already has the answer %s",
  async (answer) => {
    const answers = engineAnswers();
    await closeAll(questions([offer(answer)]), answers);
    expect(answers.declineOffer).not.toHaveBeenCalled();
  },
);

it("keeps an answer that is on its way as the only answer", async () => {
  const answers = engineAnswers(["offer", "setup-swap"]);

  await closeAll(questions([offer(), setup()]), answers);

  expect(answers.declineOffer).not.toHaveBeenCalled();
  expect(answers.cancelSetup).not.toHaveBeenCalled();
});

it("leaves a swap in setup that is already stopping", async () => {
  const stopping = engineAnswers();
  await closeAll(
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
  confirmWebsiteStart(shownStart!.id);
  const snapshot = shownStart!;
  const starting = { ...snapshot, step: "starting" as const };
  const answers = engineAnswers();

  await closeAll({ ...questions([setup()]), start: starting }, answers);

  expect(answers.closeStart).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("asks a stopped engine nothing, but still tells the website", async () => {
  const { result } = held();
  await settled();
  const answers = engineAnswers();

  await closeAll(questions([offer(), setup()], {}, false), answers);

  await expect(result).rejects.toThrow("You closed the swap");
  expect(answers.declineOffer).not.toHaveBeenCalled();
  expect(answers.cancelSetup).not.toHaveBeenCalled();
});

it("names the steps that still wait, without answers on their way", async () => {
  const { result } = held();
  await settled();
  const { id } = shownStart!;
  const state = questions([offer(), setup()]);

  expect(waitingQuestionIds(state, { sent: () => false })).toEqual([
    id,
    "offer",
    "setup-swap",
  ]);
  expect(
    waitingQuestionIds(state, { sent: (step) => step === "offer" }),
  ).toEqual([id, "setup-swap"]);
  expect(
    waitingQuestionIds(
      { ...state, engineRunning: false },
      { sent: () => false },
    ),
  ).toEqual([]);
  result.catch(() => {});
});

it("ends the other questions when one cancel fails, and reports the failure", async () => {
  const { result } = held();
  await settled();
  const answers = engineAnswers();
  answers.declineOffer.mockRejectedValue(new Error("engine refused"));

  await expect(
    closeAll(questions([offer(), setup()]), answers),
  ).rejects.toThrow("engine refused");

  await expect(result).rejects.toThrow("You closed the swap");
  expect(answers.cancelSetup).toHaveBeenCalledOnce();
});

function flowOf(
  swapId: string,
  step: BrowserStartFlow["request"]["step"],
  settledFlow = false,
): BrowserStartFlow {
  return {
    swap_id: swapId,
    ...(settledFlow ? { settled: true as const } : {}),
    request: {
      flow_id: `${swapId}-flow`,
      request_id: step.type === "Approve" ? `${swapId}-request` : undefined,
      step,
      answered: step.type === "Approve" && step.content.answer != null,
    },
  };
}

const approve = (
  swapId: string,
  answer?: boolean,
): BrowserStartFlow["request"]["step"] => ({
  type: "Approve",
  content: {
    details: { ...details, swap_id: swapId },
    context: {},
    expiration_ts: 1,
    answer,
  },
});

it("ends only the waiting steps of one website for its widget's Cancel", async () => {
  const { result } = held();
  await settled();
  const site = new Set([
    "running",
    "locking",
    "accepted",
    "offered",
    "setting",
  ]);
  const state = questions([
    flowOf("running", { type: "Run", content: { swap_id: "running" } }),
    flowOf("locking", { type: "Run", content: { swap_id: "locking" } }, true),
    flowOf("accepted", approve("accepted", true)),
    flowOf("offered", approve("offered")),
    flowOf("setting", { type: "Starting", content: { swap_id: "setting" } }),
    flowOf("other-offer", approve("other-offer")),
    flowOf("other-setup", {
      type: "Starting",
      content: { swap_id: "other-setup" },
    }),
  ]);
  const answers = engineAnswers();

  await cancelQuestions(
    state,
    answers,
    siteQuestions("https://site.test", false, (swapId) => site.has(swapId)),
  );

  await expect(result).rejects.toThrow("You closed the swap");
  expect(answers.declineOffer.mock.calls).toEqual([["offered-request"]]);
  expect(answers.cancelSetup.mock.calls).toEqual([["setting"]]);
});

it("leaves a held start of the other window kind or another website", async () => {
  const { result } = held();
  await settled();
  const answers = engineAnswers();
  const state = questions([]);

  await cancelQuestions(
    state,
    answers,
    siteQuestions("https://site.test", true, () => false),
  );
  await cancelQuestions(
    state,
    answers,
    siteQuestions("https://other.test", false, () => false),
  );

  expect(answers.closeStart).not.toHaveBeenCalled();
  result.catch(() => {});
});
