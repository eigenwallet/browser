import siteConfig from "virtual:moksha-site-config";
import {
  installBackground,
  openMoksha,
  openPrompt,
  setPromptQuestions,
} from "../../firefox/background";
import { extensionRole } from "@/extension/platform/extensionRole";
import { installBootstrap } from "./backgroundBootstrap";

if (extensionRole !== "owner") {
  document.body.textContent =
    "This page belongs to the Eigenwallet extension's background and cannot be opened in a tab.";
  throw new Error("background.html is not the extension's background view");
}

const focusWallet = () => openMoksha(true) as Promise<unknown>;
const focusPrompt = async () => {
  await openMoksha(false);
  await openPrompt();
};

const websites = import("./engineOwner").then(
  ({
    promptPending,
    promptQuestionsWaiting,
    cancelPromptQuestions,
    startExtensionOwner,
  }) => {
    setPromptQuestions({
      pending: promptPending,
      waiting: promptQuestionsWaiting,
      cancel: cancelPromptQuestions,
    });
    return startExtensionOwner({ focusWallet, focusPrompt });
  },
);
websites.catch((error: unknown) => {
  console.error("The wallet engine failed to start", error);
});
installBootstrap(websites, () => location.reload());
installBackground({ ...siteConfig, websites });
