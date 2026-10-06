import { Box, Button, CssBaseline, Typography } from "@mui/material";
import { ErrorOutlineRounded, WarningAmberRounded } from "@mui/icons-material";
import { useState, type ReactNode } from "react";
import { StyledEngineProvider, ThemeProvider } from "@mui/material/styles";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import {
  ErrorBoundary,
  GlobalSnackbarProvider,
  Theme as ThemeEnum,
} from "gui-shared/components";
import { setTheme, useAppDispatch, useSettings } from "gui-shared/store";
import { browserThemes as themes } from "./theme";
import { store } from "./store";
import { claimSingleTab, type TabOwnership } from "./singleTab";
import "@fontsource/roboto";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";

if (import.meta.env.VITE_AGENT_BRIDGE === "1") {
  if (new URLSearchParams(location.search).has("agent")) {
    import(/* @vite-ignore */ new URL("agent-bridge.js", document.baseURI).href);
  }
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <ErrorBoundary>
      <StyledEngineProvider injectFirst>
        <ConfiguredTheme>{children}</ConfiguredTheme>
      </StyledEngineProvider>
    </ErrorBoundary>
  );
}

function ConfiguredTheme({ children }: { children: React.ReactNode }) {
  const theme = useSettings((settings) => settings.theme);
  if (!Object.hasOwn(themes, theme)) {
    return <InvalidTheme theme={theme} />;
  }

  return (
    <ThemeProvider theme={themes[theme]}>
      <CssBaseline />
      <GlobalSnackbarProvider>{children}</GlobalSnackbarProvider>
    </ThemeProvider>
  );
}

function BlockedPage({
  severity,
  title,
  text,
  action,
  details,
}: {
  severity: "warning" | "error";
  title: string;
  text: ReactNode;
  action?: ReactNode;
  details?: string;
}) {
  return (
    <Box
      component="main"
      data-testid="app-blocked"
      sx={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        px: 2,
        py: 5,
        bgcolor: "background.default",
      }}
    >
      <Box sx={{ width: "100%", maxWidth: "32rem" }}>
        <Box
          aria-hidden
          sx={{
            width: 56,
            height: 56,
            mb: 3,
            display: "grid",
            placeItems: "center",
            borderRadius: "50%",
            bgcolor: "action.hover",
            color: `${severity}.main`,
            "& svg": { fontSize: 32 },
          }}
        >
          {severity === "warning" ? (
            <WarningAmberRounded />
          ) : (
            <ErrorOutlineRounded />
          )}
        </Box>
        <Typography
          component="h1"
          variant="h4"
          sx={{
            fontSize: { xs: "1.75rem", sm: "2rem" },
            fontWeight: 700,
            mb: 1,
          }}
        >
          {title}
        </Typography>
        <Typography color="text.secondary" lineHeight={1.6}>
          {text}
        </Typography>
        {action != null && (
          <Box
            sx={{
              mt: 3,
              "& .MuiButton-root": {
                minHeight: 48,
                width: { xs: "100%", sm: "auto" },
              },
            }}
          >
            {action}
          </Box>
        )}
        {details != null && (
          <Box
            component="details"
            sx={{
              mt: 3,
              color: "text.secondary",
              typography: "body2",
              overflowWrap: "anywhere",
              "& summary": { lineHeight: "40px", cursor: "pointer" },
            }}
          >
            <summary>Details</summary>
            {details}
          </Box>
        )}
      </Box>
    </Box>
  );
}

function InvalidTheme({ theme }: { theme: unknown }) {
  const dispatch = useAppDispatch();
  return (
    <ThemeProvider theme={themes[ThemeEnum.Dark]}>
      <CssBaseline />
      <BlockedPage
        severity="warning"
        title="The saved theme is not valid"
        text={
          <>
            This browser has a saved theme named “{String(theme)}”. A reset
            changes only the theme.
          </>
        }
        action={
          <Button
            variant="contained"
            size="large"
            data-testid="app-theme-reset"
            onClick={() => dispatch(setTheme(ThemeEnum.Dark))}
          >
            Reset theme
          </Button>
        }
      />
    </ThemeProvider>
  );
}

function AnotherTabHasIt() {
  return (
    <BlockedPage
      severity="warning"
      title="The wallet is open in another tab"
      text="Only one tab can use the wallet. Close the other tab, then reload this tab."
      action={
        <Button
          variant="contained"
          size="large"
          data-testid="app-second-tab-reload"
          onClick={() => location.reload()}
        >
          Reload
        </Button>
      }
    />
  );
}

function BrowserCannotRun({
  error,
  secure,
}: {
  error: unknown;
  secure: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const message = error instanceof Error ? error.message : String(error);
  if (!secure) {
    return (
      <BlockedPage
        severity="error"
        title="Open this page with https"
        text="The page address starts with http://. The wallet runs only on an https:// address."
        action={
          <Button
            variant="contained"
            size="large"
            href={location.href.replace(/^http:/, "https:")}
          >
            Open with https
          </Button>
        }
      />
    );
  }

  return (
    <BlockedPage
      severity="error"
      title="This browser cannot run the wallet"
      text="Open this page in a current version of Firefox, Chrome or Safari."
      action={
        <Button
          variant="contained"
          size="large"
          onClick={() =>
            void navigator.clipboard.writeText(location.href).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          {copied ? "Copied" : "Copy page link"}
        </Button>
      }
      details={message}
    />
  );
}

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

const container = document.getElementById("root");
const root = createRoot(container!);

let ownership: TabOwnership | null = null;
try {
  ownership = await claimSingleTab();
} catch (error) {
  root.render(
    <Provider store={store}>
      <Shell>
        <BrowserCannotRun error={error} secure={window.isSecureContext} />
      </Shell>
    </Provider>,
  );
}

if (ownership == null) {
} else if (!ownership.held) {
  root.render(
    <Provider store={store}>
      <Shell>
        <AnotherTabHasIt />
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
