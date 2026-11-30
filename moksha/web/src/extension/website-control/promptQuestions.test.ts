import { SwapDriverKind, SwapDriverPhase } from "gui-shared/models";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserStartFlow, BrowserSwapDriver } from "@/state/swapsSlice";
import {
  cancelQuestions,
  visibleQuestionIds,
  waitingQuestionIds,
  type PromptQuestionState,
} from "./promptQuestions";
import { answerWebsiteControl, approveWebsiteControl } from "./websiteControl";
import {
  awaitWebsiteStart,
  closeWebsiteStart,
  confirmWebsiteStart,
} from "./websiteStart";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";
import type {
  WebsiteControlRequest,
  WebsiteStartRequest,
} from "@/protocol/websiteRequests";

const settled = () => new Promise((resolve) => setTimeout(resolve));

let shownReview: WebsiteControlRequest | null = null;
let shownStart: WebsiteStartRequest | null = null;

afterEach(async () => {
  if (shownReview !== null) answerWebsiteControl(shownReview.id, false);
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
    declineReview: vi.fn(async (id: string) => answerWebsiteControl(id, false)),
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
    review: shownReview,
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
  const shown = [state.review?.id, state.start?.id, "offer", "setup-swap"];
  return cancelQuestions(
    state,
    answers,
    new Set(shown.filter((id) => id !== undefined)),
  );
}

function review() {
  const result = approveWebsiteControl(
    "https://site.test",
    { cmd: "resume_swap", args: { swap_id: "swap", monero_nodes: [] } },
    new AbortController().signal,
    async () => {},
    (request) => {
      shownReview = request;
    },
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

it("ends every question that waits in one window, each once", async () => {
  const control = review();
  const { result, start } = held();
  await settled();
  const answers = engineAnswers();

  await closeAll(questions([offer(), setup()]), answers);

  await expect(control).rejects.toThrow(
    new WebsiteRequestRefused(
      "You did not allow this website to resume a swap in the wallet extension.",
    ),
  );
  await expect(result).rejects.toThrow(
    new WebsiteRequestRefused(
      "You closed the swap in the wallet extension, so this website did not start it.",
    ),
  );
  expect(shownReview).toBeNull();
  expect(shownStart).toBeNull();
  expect(start).not.toHaveBeenCalled();
  expect(answers.declineOffer.mock.calls).toEqual([["offer"]]);
  expect(answers.cancelSetup.mock.calls).toEqual([["setup-swap"]]);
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

it("leaves the steps that the window did not show", async () => {
  const control = review();
  await settled();
  const answers = engineAnswers();

  await cancelQuestions(
    questions([offer(), setup()]),
    answers,
    new Set(["offer"]),
  );

  expect(answers.declineOffer.mock.calls).toEqual([["offer"]]);
  expect(answers.cancelSetup).not.toHaveBeenCalled();
  expect(shownReview).not.toBeNull();
  answerWebsiteControl(shownReview!.id, true);
  await expect(control).resolves.toBeUndefined();
});

it("shows only a website's review while it covers the other steps", async () => {
  expect(visibleQuestionIds(questions([offer(), setup()]))).toEqual([
    "offer",
    "setup-swap",
  ]);
  expect(visibleQuestionIds(questions([offer(true)]))).toEqual([]);
  review();
  await settled();
  const { id } = shownReview!;
  expect(visibleQuestionIds(questions([offer(), setup()]))).toEqual([id]);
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
