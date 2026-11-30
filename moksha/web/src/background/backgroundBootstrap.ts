import { extensionApi } from "@/shared/lib/extensionApi";
import { fromWalletTab } from "@/extension/platform/walletTab";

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
    if (!fromWalletTab(sender, api))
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

async function bootstrapStatus(api: Api): Promise<BootstrapStatus> {
  return (await api.runtime.sendMessage({ type: STATUS })) as BootstrapStatus;
}

export async function backgroundStartupFailure(
  api: Api = extensionApi(),
): Promise<string | null> {
  const status = await bootstrapStatus(api);
  return status.state === "failed" ? status.error : null;
}

const STATUS_DEADLINE_MS = 2_000;

export async function recoverBackground(
  reload: () => void,
  api: Api = extensionApi(),
): Promise<void> {
  try {
    const status = await Promise.race([
      bootstrapStatus(api),
      noAnswer(STATUS_DEADLINE_MS),
    ]);
    if (status.state === "failed")
      await api.runtime.sendMessage({ type: RETRY });
  } catch (error) {
    console.error(
      "The background page did not answer its startup query",
      error,
    );
  }
  reload();
}

function noAnswer(ms: number): Promise<never> {
  return new Promise((_, reject) =>
    setTimeout(
      () => reject(new Error(`The background page did not answer in ${ms} ms`)),
      ms,
    ),
  );
}
