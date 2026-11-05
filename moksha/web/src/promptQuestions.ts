import { SwapDriverPhase } from "gui-shared/models";
import type { BrowserSwapsState } from "./browserSwapsSlice";
import type { WebsiteControl } from "./websiteControl";
import type { WebsiteStart } from "./websiteStart";

export interface PromptQuestionState {
  review: WebsiteControl | null;
  start: WebsiteStart | null;
  swaps: Pick<BrowserSwapsState, "startFlows" | "drivers">;
  engineRunning: boolean;
}

interface PromptAnswers {
  sent(id: string): boolean;
  declineOffer(requestId: string): Promise<void>;
  cancelSetup(swapId: string): Promise<void>;
}

export async function cancelQuestions(
  { review, start, swaps, engineRunning }: PromptQuestionState,
  answers: PromptAnswers,
): Promise<void> {
  const cancels: Promise<void>[] = [];
  if (review !== null) cancels.push(review.answer(false));
  if (start !== null && start.step !== "starting") cancels.push(start.close());
  if (engineRunning) {
    for (const { swap_id, request } of Object.values(swaps.startFlows)) {
      const { step, request_id } = request;
      if (
        step.type === "Approve" &&
        step.content.answer == null &&
        request_id != null &&
        !answers.sent(request_id)
      )
        cancels.push(answers.declineOffer(request_id));
      if (
        step.type === "Starting" &&
        swaps.drivers[swap_id]?.phase !== SwapDriverPhase.Stopping &&
        !answers.sent(swap_id)
      )
        cancels.push(answers.cancelSetup(swap_id));
    }
  }
  const failures = (await Promise.allSettled(cancels)).flatMap((result) =>
    result.status === "rejected" ? [String(result.reason)] : [],
  );
  if (failures.length > 0)
    throw new Error(
      `Could not cancel every question of the closed prompt: ${failures.join("; ")}`,
    );
}
