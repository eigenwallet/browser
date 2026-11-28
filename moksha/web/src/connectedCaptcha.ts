import type { CaptchaChallenge } from "gui-shared/models";

export type CaptchaStatus = {
  requestId: string;
  siteKey: string;
  submitted: boolean;
  error: string | null;
};
export const CAPTCHA_SUBMISSION_ERROR =
  "The CAPTCHA answer could not be submitted. Retry or check the extension for details.";

export type WebsiteCaptchaRequest = CaptchaStatus & { nonce: string };
export type WebsiteCaptchaResult = {
  nonce: string;
  kind: "token" | "cancel";
  token?: string;
};

export function createCaptchaRegistry() {
  let state: ReadonlyMap<string, CaptchaStatus> = new Map();
  let resolve: ((id: string, token?: string) => Promise<void>) | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: ReadonlyMap<string, CaptchaStatus>) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const submit = async (requestId: string, token?: string) => {
    const request = state.get(requestId);
    if (!request || request.submitted || resolve === null) return;
    publish(
      new Map(state).set(requestId, {
        ...request,
        submitted: true,
        error: null,
      }),
    );
    try {
      await resolve(requestId, token);
    } catch (failure) {
      if (state.has(requestId))
        publish(
          new Map(state).set(requestId, {
            ...request,
            submitted: false,
            error: failure instanceof Error ? failure.message : String(failure),
          }),
        );
    }
  };
  return {
    snapshot: () => state,
    subscribe,
    submit,
    sync(
      challenges: readonly Omit<CaptchaChallenge, "other_methods_running">[],
      answer: NonNullable<typeof resolve>,
    ) {
      resolve = answer;
      const next = new Map(
        challenges.map((challenge) => [
          challenge.request_id,
          state.get(challenge.request_id) ?? {
            requestId: challenge.request_id,
            siteKey: challenge.site_key,
            submitted: false,
            error: null,
          },
        ]),
      );
      if (
        next.size !== state.size ||
        [...next].some(([id, value]) => state.get(id) !== value)
      )
        publish(next);
    },
    received(
      statuses: readonly CaptchaStatus[],
      answer: NonNullable<typeof resolve>,
    ) {
      resolve = answer;
      if (JSON.stringify(statuses) === JSON.stringify([...state.values()]))
        return;
      publish(new Map(statuses.map((status) => [status.requestId, status])));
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
        try {
          for (const [id, request] of delivered) {
            if (state.has(id)) continue;
            send({ type: "captcha-dismiss", nonce: request.nonce });
            delivered.delete(id);
          }
          for (const [id, status] of state) {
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
          unsubscribe = subscribe(update);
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

export const extensionCaptchas = createCaptchaRegistry();
