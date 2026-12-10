import type { WidgetChannel } from "@/engine-client/engineConnection";
import type { WidgetSite } from "@/widgetProtocol";
import { installEngineConnection } from "@/engine-client/engine";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { configureHost, FeedbackAvailability } from "gui-shared/host";
import { SwapWidget } from "@/SwapWidget";
import { browserHost } from "@/app/host";
import { Shell } from "@/app/Shell";
import { setBitcoinAmountInput } from "@/state/bitcoinLockSlice";
import { store } from "@/state/store";

export function renderWidget(
  container: HTMLElement,
  engine: WidgetChannel,
  {
    amount,
    background,
    theme,
  }: Pick<WidgetSite, "amount" | "background" | "theme">,
) {
  if (amount !== undefined) store.dispatch(setBitcoinAmountInput(amount));
  installEngineConnection(engine);
  configureHost(browserHost);
  createRoot(container).render(
    <Provider store={store}>
      <Shell theme={theme}>
        <FeedbackAvailability available={false}>
          <SwapWidget background={background} />
        </FeedbackAvailability>
      </Shell>
    </Provider>,
  );
}
