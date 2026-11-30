import { createTheme } from "@mui/material/styles";
import { Theme, themes } from "gui-shared/components";

function createBrowserTheme(mode: Theme) {
  const dark = mode === Theme.Dark;
  const ink = dark ? "#ffffff" : "#000000";
  const inkHover = dark ? "#e2e2e2" : "#333333";
  const field = dark ? "#282828" : "#f3f3f3";
  const fieldHover = dark ? "#333333" : "#e8e8e8";
  const shared = themes[mode];
  const amber = "#ffc043";
  const red = shared.palette.error.main;
  const phone = "@media (max-width: 599.95px)";

  return createTheme(shared, {
    palette: {
      background: {
        default: dark ? "#000000" : "#ffffff",
        paper: dark ? "#141414" : "#ffffff",
      },
      text: {
        primary: ink,
        secondary: dark ? "#a6a6a6" : "#5e5e5e",
      },
      divider: dark ? "#2e2e2e" : "#e8e8e8",
      action: { hover: field, selected: fieldHover },
    },
    shape: { borderRadius: 4 },
    typography: {
      fontFamily: '"Roboto", "Helvetica Neue", Arial, sans-serif',
      h3: { fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.1 },
      h4: { fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.15 },
      h5: { fontWeight: 500, letterSpacing: "-0.015em", lineHeight: 1.25 },
      h6: { fontWeight: 500, letterSpacing: "-0.01em" },
      button: { fontWeight: 500, textTransform: "none" },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          ".notistack-MuiContent.notistack-MuiContent": {
            backgroundColor: "#262626",
            color: "#ffffff",
            borderRadius: 12,
            boxShadow: "0 8px 32px rgba(0, 0, 0, 0.32)",
            fontWeight: 500,
            padding: "6px 8px 6px 16px",
            flexWrap: "nowrap",
          },
          ".notistack-MuiContent #notistack-snackbar": { flex: 1, minWidth: 0 },
          ".notistack-MuiContent-success #notistack-snackbar > svg": {
            color: "#3ccb7f",
          },
          ".notistack-MuiContent-error #notistack-snackbar > svg": {
            color: "#ff6a5c",
          },
          ".notistack-MuiContent-warning #notistack-snackbar > svg": {
            color: amber,
          },
          ".notistack-MuiContent .MuiIconButton-root": { color: "#ffffff" },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: "none" },
          outlined: { borderRadius: 12 },
          elevation3: {
            borderRadius: 16,
            boxShadow: dark
              ? "0 0 0 1px #2e2e2e"
              : "0 2px 16px rgba(0, 0, 0, 0.08)",
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: { borderRadius: 8, textTransform: "none" },
          sizeLarge: { minHeight: 56, fontSize: "1.125rem" },
          outlined: {
            backgroundColor: field,
            borderColor: "transparent",
            "&:hover": {
              backgroundColor: fieldHover,
              borderColor: "transparent",
            },
            "&.Mui-disabled": {
              backgroundColor: field,
              borderColor: "transparent",
            },
          },
          containedPrimary: {
            backgroundColor: ink,
            color: dark ? "#000000" : "#ffffff",
            "&:hover": { backgroundColor: inkHover },
          },
        },
      },
      MuiIconButton: { defaultProps: { color: "inherit" } },
      MuiTextField: { defaultProps: { variant: "filled" } },
      MuiFilledInput: {
        defaultProps: { disableUnderline: true },
        styleOverrides: {
          root: {
            backgroundColor: field,
            borderRadius: 8,
            "&:hover, &.Mui-focused": { backgroundColor: field },
            "&:hover:not(.Mui-disabled)": { backgroundColor: fieldHover },
            "&.Mui-focused": { boxShadow: `inset 0 0 0 2px ${ink}` },
            "&.Mui-error": {
              boxShadow: `inset 0 0 0 2px ${shared.palette.error.main}`,
            },
            "&.Mui-disabled": { backgroundColor: field, opacity: 0.6 },
          },
          hiddenLabel: {
            "& .MuiInputBase-input": { paddingTop: 13, paddingBottom: 13 },
          },
        },
      },
      MuiInputLabel: {
        styleOverrides: {
          filled: { "&.Mui-focused": { color: ink } },
        },
      },
      MuiLinearProgress: {
        styleOverrides: { root: { borderRadius: 2 } },
      },
      MuiDialog: {
        defaultProps: { slotProps: { paper: { variant: "elevation" } } },
        styleOverrides: {
          container: { [phone]: { alignItems: "flex-end" } },
          paper: {
            "&:not(.MuiDialog-paperFullScreen)": {
              borderRadius: 16,
              boxShadow: "0 8px 40px rgba(0, 0, 0, 0.24)",
              [phone]: {
                margin: 0,
                width: "100%",
                maxWidth: "100%",
                maxHeight: "calc(100% - 48px)",
                borderBottomLeftRadius: 0,
                borderBottomRightRadius: 0,
              },
            },
          },
        },
      },
      MuiDialogTitle: {
        styleOverrides: {
          root: {
            fontSize: "1.25rem",
            fontWeight: 700,
            letterSpacing: "-0.01em",
            padding: "20px 24px 8px",
          },
        },
      },
      MuiDialogActions: {
        styleOverrides: {
          root: {
            padding: "12px 24px 20px",
            gap: 8,
            "& > .MuiButton-root, & > span > .MuiButton-root": {
              minHeight: 44,
              paddingInline: 20,
            },
            [phone]: {
              "& > .MuiButton-root, & > span": { flex: 1 },
              "& > span > .MuiButton-root": { width: "100%" },
            },
          },
        },
      },
      MuiAlert: {
        styleOverrides: {
          root: {
            borderRadius: 12,
            padding: "12px 16px",
            alignItems: "flex-start",
            "& .MuiAlert-action .MuiButton-root": { fontWeight: 700 },
            "& .MuiButton-outlined": {
              backgroundColor: dark ? "#141414" : "#ffffff",
            },
          },
          icon: { marginRight: 12, padding: "1px 0", opacity: 1 },
          message: {
            padding: "2px 0",
            lineHeight: 1.45,
            overflowWrap: "anywhere",
            minWidth: "min(100%, 12rem)",
          },
          action: { paddingTop: 0, alignSelf: "center" },
          standardInfo: {
            backgroundColor: field,
            color: ink,
            "& .MuiAlert-icon": { color: ink },
          },
          standardSuccess: {
            backgroundColor: field,
            color: ink,
            "& .MuiAlert-icon": { color: shared.palette.success.main },
          },
          standardWarning: {
            backgroundColor: dark ? "rgba(255, 192, 67, 0.14)" : "#fff4dc",
            color: ink,
            "& .MuiAlert-icon": { color: dark ? amber : "#8a5a00" },
          },
          standardError: {
            backgroundColor: dark ? "rgba(244, 67, 54, 0.16)" : "#fdecea",
            color: ink,
            "& .MuiAlert-icon": { color: red },
          },
          filledWarning: {
            backgroundColor: amber,
            color: "#000000",
            "& .MuiAlert-icon": { color: "#000000" },
          },
          filledError: { backgroundColor: "#e11900", color: "#ffffff" },
          filledInfo: {
            backgroundColor: ink,
            color: dark ? "#000000" : "#ffffff",
          },
        },
      },
      MuiAlertTitle: {
        styleOverrides: {
          root: {
            fontWeight: 700,
            fontSize: "0.9375rem",
            lineHeight: 1.4,
            marginTop: 0,
            marginBottom: 2,
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { borderBottomColor: dark ? "#2e2e2e" : "#e8e8e8" },
          head: { fontWeight: 700, color: dark ? "#a6a6a6" : "#5e5e5e" },
        },
      },
      MuiTabs: {
        styleOverrides: { indicator: { backgroundColor: ink, height: 3 } },
      },
      MuiTab: {
        styleOverrides: {
          root: {
            textTransform: "none",
            fontWeight: 500,
            "&.Mui-selected": { color: ink, fontWeight: 700 },
          },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: {
            fontSize: "0.8125rem",
            padding: "8px 12px",
            borderRadius: 6,
            backgroundColor: dark ? "#f3f3f3" : "#000000",
            color: dark ? "#000000" : "#ffffff",
          },
        },
      },
    },
  });
}

export const browserThemes = {
  [Theme.Light]: createBrowserTheme(Theme.Light),
  [Theme.Dark]: createBrowserTheme(Theme.Dark),
};
