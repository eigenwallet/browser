import { extensionRole } from "@/extension/platform/extensionRole";
import { widgetMakerReceived } from "@/shared/lib/siteMaker";
import { WIDGET_NONCE } from "@/widgetProtocol";
import { connectWidget } from "@/widgetTransport";

const nonce = location.hash.slice(1);
history.replaceState(null, "", location.pathname);

async function start() {
  const { site, engine } = await connectWidget(nonce);
  widgetMakerReceived(site.maker);
  const { renderWidget } = await import("./widgetApp");
  renderWidget(document.getElementById("root")!, engine, site);
}

if (extensionRole === "widget" && WIDGET_NONCE.test(nonce))
  start().catch((error: unknown) => {
    console.warn("The swap widget did not start", error);
  });
