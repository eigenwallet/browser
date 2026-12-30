import { extensionApi } from "@/shared/lib/extensionApi";
import { fromWalletUi } from "@/extension/platform/walletTab";

export type BootstrapStatus =
  | { state: "starting" }
  | { state: "ready" }
  | { state: "failed"; error: string };

const STATUS = "moksha-bootstrap-status";
const RETRY = "moksha-bootstrap-retry";

type Api = Pick<ReturnType<typeof extensionApi>, "runtime">;

export function installBootstrap(
  started: Promise<unknown>,
  restart: () => void,
  api: Api = extensionApi(),
) {
  let status: BootstrapStatus = { state: "starting" };
  started.then(
    () => {
      status = { state: "ready" };
    },
    (error: unknown) => {
      status = {
        state: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
    },
  );
  api.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== STATUS && message?.type !== RETRY) return undefined;
    if (!fromWalletUi(sender, api))
      return Promise.reject(
        new Error("Only the extension's wallet tab may ask about its startup"),
      );
    if (message.type === STATUS) return Promise.resolve(status);
    if (status.state !== "failed")
      return Promise.reject(
        new Error(
          "The wallet engine did not fail to start; use Restart wallet engine in Settings",
        ),
      );
    setTimeout(restart, 0);
    return Promise.resolve({ ok: true });
  });
}

const STATUS_DEADLINE_MS = 2_000;

async function askBackground(api: Api, type: typeof STATUS | typeof RETRY) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(`The background page did not answer in ${STATUS_DEADLINE_MS} ms`),
        ),
      STATUS_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([api.runtime.sendMessage({ type }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function backgroundStartupFailure(
  api: Api = extensionApi(),
): Promise<string | null> {
  const status = (await askBackground(api, STATUS)) as
    | BootstrapStatus
    | undefined;
  if (status === undefined)
    throw new Error("The background page did not answer");
  return status.state === "failed" ? status.error : null;
}

export async function recoverBackground(
  reload: () => void,
  api: Api = extensionApi(),
): Promise<void> {
  try {
    const failure = await backgroundStartupFailure(api);
    if (failure !== null) await askBackground(api, RETRY);
  } catch (error) {
    console.error(
      "The background page did not answer its startup query",
      error,
    );
  }
  reload();
}
