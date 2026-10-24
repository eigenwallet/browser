import siteConfig from "virtual:moksha-site-config";
// @ts-expect-error Plain JavaScript shared with the extension's unit tests.
import { installBackground, openMoksha } from "../firefox/background.js";
import { extensionRole } from "./extensionRole";
import { installBootstrap } from "./backgroundBootstrap";

if (extensionRole !== "owner") {
  document.body.textContent =
    "This page belongs to the Eigenwallet extension's background and cannot be opened in a tab.";
  throw new Error("background.html is not the extension's background view");
}

const focusWallet = () => openMoksha(true) as Promise<unknown>;

const websites = import("./engine").then(({ startExtensionOwner }) =>
  startExtensionOwner({ focusWallet }),
);
websites.catch((error: unknown) => {
  console.error("The wallet engine failed to start", error);
});
installBootstrap(websites, () => location.reload());
installBackground({ ...siteConfig, websites });
