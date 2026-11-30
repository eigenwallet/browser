import type { CaptchaChallenge } from "gui-shared/models";
import { store } from "@/state/store";
import {
  delegatedChallengesChanged,
  selectDelegatedChallenges,
} from "@/state/captchaSlice";
import type {
  CaptchaStatuses,
  WebsiteCaptchaRequest,
  WebsiteCaptchaResult,
} from "@/protocol/captcha";

export const CAPTCHA_SUBMISSION_ERROR =
  "The CAPTCHA answer could not be submitted. Retry or check the extension for details.";

export function createCaptchaRegistry(statuses: {
  get(): CaptchaStatuses;
  set(next: CaptchaStatuses): void;
  subscribe(listener: () => void): () => void;
}) {
  let resolve: ((id: string, token?: string) => Promise<void>) | null = null;
  const submit = async (requestId: string, token?: string) => {
    const request = statuses.get()[requestId];
    if (!request || request.submitted || resolve === null) return;
    statuses.set({
      ...statuses.get(),
      [requestId]: { ...request, submitted: true, error: null },
    });
    try {
      await resolve(requestId, token);
    } catch (failure) {
      const current = statuses.get();
      if (Object.hasOwn(current, requestId))
        statuses.set({
          ...current,
          [requestId]: {
            ...request,
            submitted: false,
            error: failure instanceof Error ? failure.message : String(failure),
          },
        });
    }
  };
  return {
    submit,
    sync(
      challenges: readonly Omit<CaptchaChallenge, "other_methods_running">[],
      answer: NonNullable<typeof resolve>,
    ) {
      resolve = answer;
      const state = statuses.get();
      const next = Object.fromEntries(
        challenges.map((challenge) => [
          challenge.request_id,
          state[challenge.request_id] ?? {
            requestId: challenge.request_id,
            siteKey: challenge.site_key,
            submitted: false,
            error: null,
          },
        ]),
      );
      const ids = Object.keys(next);
      if (
        ids.length !== Object.keys(state).length ||
        ids.some((id) => state[id] !== next[id])
      )
        statuses.set(next);
    },
    createClient(send: (message: unknown) => void, onDisconnect: () => void) {
      const delivered = new Map<string, WebsiteCaptchaRequest>();
      let unsubscribe: (() => void) | null = null;
      const disconnect = () => {
        unsubscribe?.();
        unsubscribe = null;
        delivered.clear();
      };
      const update = () => {
        const state = statuses.get();
        try {
          for (const [id, request] of delivered) {
            if (Object.hasOwn(state, id)) continue;
            send({ type: "captcha-dismiss", nonce: request.nonce });
            delivered.delete(id);
          }
          for (const [id, status] of Object.entries(state)) {
            const previous = delivered.get(id);
            const error = status.error === null ? null : CAPTCHA_SUBMISSION_ERROR;
            if (
              previous &&
              previous.submitted === status.submitted &&
              previous.error === error
            )
              continue;
            const request = {
              ...status,
              error,
              nonce: previous?.nonce ?? crypto.randomUUID(),
            };
            delivered.set(id, request);
            send({ type: "captcha", request });
          }
        } catch {
          disconnect();
          onDisconnect();
        }
      };
      return {
        connect() {
          unsubscribe = statuses.subscribe(update);
          update();
        },
        disconnect,
        receive(value: unknown) {
          if (
            unsubscribe === null ||
            typeof value !== "object" ||
            value === null
          )
            return;
          const message = value as Partial<WebsiteCaptchaResult>;
          const request = [...delivered.values()].find(
            (entry) => entry.nonce === message.nonce,
          );
          if (!request) return;
          if (message.kind === "cancel") void submit(request.requestId);
          else if (
            message.kind === "token" &&
            typeof message.token === "string" &&
            message.token.length > 0 &&
            message.token.length <= 16_384
          )
            void submit(request.requestId, message.token);
        },
      };
    },
  };
}

export const extensionCaptchas = createCaptchaRegistry({
  get: () => selectDelegatedChallenges(store.getState()),
  set: (next) => store.dispatch(delegatedChallengesChanged(next)),
  subscribe: store.subscribe,
});
