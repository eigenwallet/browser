import { BitcoinNetwork } from "gui-shared/models";
import { extensionRole } from "@/extension/platform/extensionRole";
import { configuredMaker, type SiteMaker } from "@/makerConfig";
import type { WidgetSite } from "@/widgetProtocol";

export { parseSiteMaker, type SiteMaker } from "@/makerConfig";

let widgetMaker: WidgetSite["maker"] | null = null;

export function widgetMakerReceived(maker: WidgetSite["maker"]) {
  if (widgetMaker !== null) throw new Error("The widget already has a maker");
  widgetMaker = maker;
}

export function deploymentMaker(
  network: BitcoinNetwork,
): Omit<SiteMaker, "label"> {
  if (extensionRole !== "widget")
    return configuredMaker(
      network,
      import.meta.env.VITE_SITE_MAKER,
      import.meta.env.VITE_MAKER_ADDRESS,
    );
  if (widgetMaker === null)
    throw new Error("The widget read its maker before the wallet sent it");
  return widgetMaker;
}
