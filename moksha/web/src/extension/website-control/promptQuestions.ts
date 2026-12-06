import { SwapDriverPhase } from "gui-shared/models";
import type { SwapsState } from "@/state/swapsSlice";
import type { WebsiteStartRequest } from "@/protocol/websiteRequests";

export interface PromptQuestionSource {
  start: WebsiteStartRequest | null;
  swaps: Pick<SwapsState, "startFlows" | "drivers">;
}

export interface PromptQuestionState extends PromptQuestionSource {
  engineRunning: boolean;
}

interface PromptAnswers {
  sent(id: string): boolean;
  closeStart(id: string): Promise<void>;
  declineOffer(requestId: string): Promise<void>;
  cancelSetup(swapId: string): Promise<void>;
}

export type PromptQuestion =
  | { kind: "start"; id: string; start: WebsiteStartRequest }
  | { kind: "offer"; id: string; swapId: string }
  | { kind: "setup"; id: string; swapId: string };

function closableQuestions({
  start,
  swaps,
}: PromptQuestionSource): PromptQuestion[] {
  const questions: PromptQuestion[] = [];
  if (start !== null && start.step !== "starting")
    questions.push({ kind: "start", id: start.id, start });
  for (const { swap_id, request } of Object.values(swaps.startFlows)) {
    const { step, request_id } = request;
    if (
      step.type === "Approve" &&
      step.content.answer == null &&
      request_id != null
    )
      questions.push({ kind: "offer", id: request_id, swapId: swap_id });
    if (
      step.type === "Starting" &&
      swaps.drivers[swap_id]?.phase !== SwapDriverPhase.Stopping
    )
      questions.push({ kind: "setup", id: swap_id, swapId: swap_id });
  }
  return questions;
}

export function visibleQuestionIds(source: PromptQuestionSource): string[] {
  return closableQuestions(source).map(({ id }) => id);
}

export function waitingQuestionIds(
  state: PromptQuestionState,
  answers: Pick<PromptAnswers, "sent">,
): string[] {
  if (!state.engineRunning) return [];
  return closableQuestions(state)
    .filter(({ id }) => !answers.sent(id))
    .map(({ id }) => id);
}

export function siteQuestions(
  origin: string,
  privateWindow: boolean,
  startedOn: (swapId: string) => boolean,
): (question: PromptQuestion) => boolean {
  return (question) =>
    question.kind === "start"
      ? question.start.origin === origin &&
        question.start.privateWindow === privateWindow
      : startedOn(question.swapId);
}

export async function cancelQuestions(
  state: PromptQuestionState,
  answers: PromptAnswers,
  include: (question: PromptQuestion) => boolean,
): Promise<void> {
  const cancels: Promise<void>[] = [];
  for (const question of closableQuestions(state)) {
    if (!include(question) || answers.sent(question.id)) continue;
    if (question.kind === "start")
      cancels.push(answers.closeStart(question.id));
    if (!state.engineRunning) continue;
    if (question.kind === "offer")
      cancels.push(answers.declineOffer(question.id));
    if (question.kind === "setup")
      cancels.push(answers.cancelSetup(question.id));
  }
  const failures = (await Promise.allSettled(cancels)).flatMap((result) =>
    result.status === "rejected" ? [String(result.reason)] : [],
  );
  if (failures.length > 0)
    throw new Error(`Could not cancel every question: ${failures.join("; ")}`);
}
