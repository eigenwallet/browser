import { Button } from "@mui/material";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { store } from "@/state/store";
import BrowserRequired, { browserRequirement } from "./BrowserRequired";
import { BlockedPage, loadFonts, Shell } from "./Shell";

function StartupFailure({ error }: { error: unknown }) {
  return (
    <BlockedPage
      severity="error"
      title="The wallet page failed to start"
      text="The page may have changed while this tab was loading. Reload it to use the current release."
      action={
        <Button
          variant="contained"
          size="large"
          onClick={() => location.reload()}
        >
          Reload page
        </Button>
      }
      details={error instanceof Error ? error.message : String(error)}
    />
  );
}

export async function startApplication(connect: () => Promise<void>) {
  const container = document.getElementById("root");
  const root = createRoot(container!);

  const requirement = browserRequirement(navigator);
  if (requirement) {
    root.render(
      <Provider store={store}>
        <Shell>
          <BrowserRequired reason={requirement} />
        </Shell>
      </Provider>,
    );
  } else {
    try {
      const [{ configureHost, FeedbackAvailability }, { browserHost }, page] =
        await Promise.all([
          import("gui-shared/host"),
          import("./host"),
          import("./BrowserTakerPage"),
          connect(),
          loadFonts(),
        ]);

      configureHost(browserHost);

      const BrowserTakerPage = page.default;

      root.render(
        <Provider store={store}>
          <Shell>
            <FeedbackAvailability available={false}>
              <BrowserTakerPage />
            </FeedbackAvailability>
          </Shell>
        </Provider>,
      );
    } catch (error) {
      root.render(
        <Provider store={store}>
          <Shell>
            <StartupFailure error={error} />
          </Shell>
        </Provider>,
      );
    }
  }
}
