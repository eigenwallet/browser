import siteConfig from "virtual:moksha-site-config";
import {
  installBackground,
  openMoksha,
  openMokshaSwaps,
  openPrompt,
  openVerifyWidget,
  clearStartupFailure,
  setPromptQuestions,
  showStartupFailure,
} from "../../firefox/background";
import { extensionRole } from "@/extension/platform/extensionRole";
import { appendLogs } from "@/engine-client/logArchive";
import {
  installJsLogCapture,
  installJsLogReceiver,
} from "@/engine-client/jsLog";
import { installBootstrap } from "./backgroundBootstrap";
import { nextRestartDelay } from "./restartBackoff";
import { installWalletUiPort } from "./walletUiHost";

if (extensionRole !== "owner") {
  document.body.textContent =
    "This page belongs to the Eigenwallet extension's background and cannot be opened in a tab.";
  throw new Error("background.html is not the extension's background view");
}

installJsLogCapture("background", appendLogs);
installJsLogReceiver();
console.info("Extension background page starting");

const focusWallet = () => openMoksha(true) as Promise<unknown>;
const focusSwaps = () => openMokshaSwaps() as Promise<unknown>;
const focusPrompt = async () => {
  await openMoksha(false);
  await openPrompt();
};

const engineOwner = import("./engineOwner");
export const walletIdle = () =>
  engineOwner.then(
    (owner) => owner.walletIdle(),
    () => true,
  );
const started = engineOwner.then(
  ({
    promptPending,
    promptQuestionsWaiting,
    cancelPromptQuestions,
    startEngineOwner,
  }) => {
    setPromptQuestions({
      pending: promptPending,
      waiting: promptQuestionsWaiting,
      cancel: cancelPromptQuestions,
    });
    return startEngineOwner({
      focusWallet,
      focusSwaps,
      focusPrompt,
      verifyWidget: openVerifyWidget,
    });
  },
);
const widgets = started.then(({ widgets }) => {
  console.info("Extension engine owner ready");
  clearStartupFailure();
  return widgets;
});
widgets.catch((error: unknown) => {
  console.error("The wallet engine failed to start", error);
  showStartupFailure();
  setTimeout(() => location.reload(), nextRestartDelay());
});
installBootstrap(started, () => location.reload());
installWalletUiPort(started);
installBackground({
  ...siteConfig,
  widgets,
  reportFailure: (origin, error) =>
    engineOwner.then(({ reportWebsiteFailure }) =>
      reportWebsiteFailure(origin, error),
    ),
});
