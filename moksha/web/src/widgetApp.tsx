import type { WidgetChannel } from "@/engine-client/engineConnection";
import { installEngineConnection } from "@/engine-client/engine";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { configureHost, FeedbackAvailability } from "gui-shared/host";
import { SwapWidget } from "@/SwapWidget";
import { browserHost } from "@/app/host";
import { Shell } from "@/app/Shell";
import { store } from "@/state/store";

export function renderWidget(container: HTMLElement, engine: WidgetChannel) {
  installEngineConnection(engine);
  configureHost(browserHost);
  createRoot(container).render(
    <Provider store={store}>
      <Shell>
        <FeedbackAvailability available={false}>
          <SwapWidget />
        </FeedbackAvailability>
      </Shell>
    </Provider>,
  );
}
