import {
  Box,
  Button,
  CssBaseline,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { ErrorOutlineRounded, WarningAmberRounded } from "@mui/icons-material";
import { useEffect, type ReactNode } from "react";
import { StyledEngineProvider, ThemeProvider } from "@mui/material/styles";
import {
  ErrorBoundary,
  GlobalSnackbarProvider,
  Theme as ThemeEnum,
} from "gui-shared/components";
import { setTheme, useAppDispatch, useSettings } from "gui-shared/store";
import { browserThemes as themes } from "./theme";
import { WindowPage } from "./AppWindow";
import ShellErrorBoundary from "./ShellErrorBoundary";
import { writeThemeHint } from "./themeHint";
import { useBrowserSelector } from "@/state/store";
import { selectThemeFollowsSystem } from "@/state/browserSettingsSlice";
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

export function Shell({
  children,
  theme,
}: {
  children: React.ReactNode;
  theme?: `${ThemeEnum}`;
}) {
  return (
    <ShellErrorBoundary>
      <StyledEngineProvider injectFirst>
        <ConfiguredTheme fixed={theme}>
          <ErrorBoundary>
            <GlobalSnackbarProvider>{children}</GlobalSnackbarProvider>
          </ErrorBoundary>
        </ConfiguredTheme>
      </StyledEngineProvider>
    </ShellErrorBoundary>
  );
}

function ConfiguredTheme({
  children,
  fixed,
}: {
  children: React.ReactNode;
  fixed: `${ThemeEnum}` | undefined;
}) {
  const shown = useShownTheme();
  const theme = fixed ?? shown;
  const valid = Object.hasOwn(themes, theme);
  useEffect(() => {
    if (valid && !isWidget) writeThemeHint(themes[theme].palette.mode);
  }, [valid, theme]);
  if (!valid) return <InvalidTheme theme={theme} />;

  return (
    <ThemeProvider theme={themes[theme]}>
      <CssBaseline enableColorScheme />
      {children}
    </ThemeProvider>
  );
}

function useShownTheme(): ThemeEnum {
  const picked = useSettings((settings) => settings.theme);
  const followsSystem = useBrowserSelector(selectThemeFollowsSystem);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)", {
    noSsr: true,
  });
  if (!followsSystem) return picked;
  return systemDark ? ThemeEnum.Dark : ThemeEnum.Light;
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

function InvalidTheme({ theme }: { theme: unknown }) {
  const dispatch = useAppDispatch();
  return (
    <ThemeProvider theme={themes[ThemeEnum.Light]}>
      <CssBaseline enableColorScheme />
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
            onClick={() => dispatch(setTheme(ThemeEnum.Light))}
          >
            Reset theme
          </Button>
        }
      />
    </ThemeProvider>
  );
}
