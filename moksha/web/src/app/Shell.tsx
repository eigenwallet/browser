import {
  Box,
  Button,
  CssBaseline,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { ErrorOutlineRounded, WarningAmberRounded } from "@mui/icons-material";
import { useEffect, type ReactNode } from "react";
import {
  StyledEngineProvider,
  ThemeProvider,
  type Theme as MuiTheme,
} from "@mui/material/styles";
import type { UnknownAction } from "@reduxjs/toolkit";
import {
  ErrorBoundary,
  GlobalSnackbarProvider,
  Theme as ThemeEnum,
} from "gui-shared/components";
import { setTheme, useAppDispatch, useSettings } from "gui-shared/store";
import { browserThemes, namedBrowserThemes as themes } from "./theme";
import { WindowPage } from "./AppWindow";
import ShellErrorBoundary from "./ShellErrorBoundary";
import { writeThemeHint } from "./themeHint";
import { useBrowserSelector } from "@/state/store";
import {
  selectDarkTheme,
  selectLightTheme,
  selectThemeFollowsSystem,
  setDarkTheme,
  setLightTheme,
} from "@/state/browserSettingsSlice";
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
} from "@/shared/lib/themeNames";
import { isWidget } from "@/extension/platform/extensionRole";
import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import "@fontsource/roboto";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";

export const FONT_WAIT_MS = 500;

export function loadFonts(): Promise<void> {
  let timer: number | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = window.setTimeout(resolve, FONT_WAIT_MS);
  });
  const loaded = Promise.all(
    ["400", "500", "700"].map((weight) =>
      document.fonts.load(`${weight} 1em Roboto`),
    ),
  )
    .then(
      () => undefined,
      (error: unknown) => console.warn("Could not load the fonts", error),
    )
    .finally(() => window.clearTimeout(timer));
  return Promise.race([loaded, deadline]);
}

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <ShellErrorBoundary>
      <StyledEngineProvider injectFirst>
        <ConfiguredTheme>
          <ErrorBoundary>
            <GlobalSnackbarProvider>{children}</GlobalSnackbarProvider>
          </ErrorBoundary>
        </ConfiguredTheme>
      </StyledEngineProvider>
    </ShellErrorBoundary>
  );
}

function ConfiguredTheme({ children }: { children: React.ReactNode }) {
  const shown = useShownTheme();
  const theme = "theme" in shown ? shown.theme : null;
  useEffect(() => {
    if (theme !== null && !isWidget)
      writeThemeHint(theme.palette.mode, theme.palette.background.desk);
  }, [theme]);
  if ("invalid" in shown) return <InvalidTheme {...shown} />;

  return (
    <ThemeProvider theme={shown.theme}>
      <CssBaseline enableColorScheme />
      {children}
    </ThemeProvider>
  );
}

type ShownTheme =
  { theme: MuiTheme } | { invalid: string; reset: UnknownAction };

function useShownTheme(): ShownTheme {
  const picked = useSettings((settings) => settings.theme);
  const followsSystem = useBrowserSelector(selectThemeFollowsSystem);
  const lightName = useBrowserSelector(selectLightTheme);
  const darkName = useBrowserSelector(selectDarkTheme);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)", {
    noSsr: true,
  });
  const systemMode = systemDark ? ThemeEnum.Dark : ThemeEnum.Light;
  const mode = followsSystem ? systemMode : picked;
  if (mode === ThemeEnum.Light)
    return themeNamed(
      themes[ThemeEnum.Light],
      lightName,
      setLightTheme(DEFAULT_LIGHT_THEME),
    );
  if (mode === ThemeEnum.Dark)
    return themeNamed(
      themes[ThemeEnum.Dark],
      darkName,
      setDarkTheme(DEFAULT_DARK_THEME),
    );
  return { invalid: String(mode), reset: setTheme(ThemeEnum.Light) };
}

function themeNamed(
  byName: Record<string, MuiTheme>,
  name: string,
  reset: UnknownAction,
): ShownTheme {
  if (!Object.hasOwn(byName, name)) return { invalid: name, reset };
  return { theme: byName[name] };
}

export function BlockedPage({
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
  const page = (
    <>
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
    </>
  );
  if (isWidget || PROMPT_WINDOW) {
    return (
      <Box
        component="main"
        data-testid="app-blocked"
        sx={{
          minHeight: "100dvh",
          display: "flex",
          px: 2,
          py: 5,
          bgcolor: "background.default",
        }}
      >
        <Box sx={{ width: "100%", maxWidth: "32rem", m: "auto" }}>{page}</Box>
      </Box>
    );
  }
  return (
    <WindowPage testId="app-blocked" maxWidth="32rem">
      {page}
    </WindowPage>
  );
}

function InvalidTheme({
  invalid,
  reset,
}: {
  invalid: string;
  reset: UnknownAction;
}) {
  const dispatch = useAppDispatch();
  return (
    <ThemeProvider theme={browserThemes[ThemeEnum.Light]}>
      <CssBaseline enableColorScheme />
      <BlockedPage
        severity="warning"
        title="The saved theme is not valid"
        text={
          <>
            This browser has a saved theme named “{invalid}”. A reset changes
            only the theme.
          </>
        }
        action={
          <Button
            variant="contained"
            size="large"
            data-testid="app-theme-reset"
            onClick={() => dispatch(reset)}
          >
            Reset theme
          </Button>
        }
      />
    </ThemeProvider>
  );
}
