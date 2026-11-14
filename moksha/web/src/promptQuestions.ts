import { SwapDriverPhase } from "gui-shared/models";
import type { BrowserSwapsState } from "./browserSwapsSlice";
import type { WebsiteControl } from "./websiteControl";
import type { WebsiteStart } from "./websiteStart";

export interface PromptQuestionSource {
  review: WebsiteControl | null;
  start: WebsiteStart | null;
  swaps: Pick<BrowserSwapsState, "startFlows" | "drivers">;
}

export interface PromptQuestionState extends PromptQuestionSource {
  engineRunning: boolean;
}

interface PromptAnswers {
  sent(id: string): boolean;
  declineOffer(requestId: string): Promise<void>;
  cancelSetup(swapId: string): Promise<void>;
}

type PromptQuestion =
  | { kind: "review"; id: string; review: WebsiteControl }
  | { kind: "start"; id: string; start: WebsiteStart }
  | { kind: "offer"; id: string }
  | { kind: "setup"; id: string };

function closableQuestions({
  review,
  start,
  swaps,
}: PromptQuestionSource): PromptQuestion[] {
  const questions: PromptQuestion[] = [];
  if (review !== null)
    questions.push({ kind: "review", id: review.id, review });
  if (start !== null && start.step !== "starting")
    questions.push({ kind: "start", id: start.id, start });
  for (const { swap_id, request } of Object.values(swaps.startFlows)) {
    const { step, request_id } = request;
    if (
      step.type === "Approve" &&
      step.content.answer == null &&
      request_id != null
    )
      questions.push({ kind: "offer", id: request_id });
    if (
      step.type === "Starting" &&
      swaps.drivers[swap_id]?.phase !== SwapDriverPhase.Stopping
    )
      questions.push({ kind: "setup", id: swap_id });
  }
  return questions;
}

export function visibleQuestionIds(source: PromptQuestionSource): string[] {
  if (source.review !== null) return [source.review.id];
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

export async function cancelQuestions(
  state: PromptQuestionState,
  answers: PromptAnswers,
  shown: ReadonlySet<string>,
): Promise<void> {
  const cancels: Promise<void>[] = [];
  for (const question of closableQuestions(state)) {
    if (!shown.has(question.id) || answers.sent(question.id)) continue;
    if (question.kind === "review") cancels.push(question.review.answer(false));
    if (question.kind === "start") cancels.push(question.start.close());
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
    throw new Error(
      `Could not cancel every question of the closed prompt: ${failures.join("; ")}`,
    );
}
