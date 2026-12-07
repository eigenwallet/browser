import {
  createTheme,
  type PaletteColor,
  type PaletteMode,
} from "@mui/material/styles";
import { Theme, themes } from "gui-shared/components";
import { BOLD_LINE, INSET_FOCUS } from "@/shared/ui/lines";

function createBrowserTheme(mode: Theme) {
  const dark = mode === Theme.Dark;
  const ink = dark ? "#ffffff" : "#1c1814";
  const inkHover = dark ? "#e2e2e2" : "#3d362e";
  const paper = dark ? "#252525" : "#fffdf9";
  const secondary = dark ? "#c4c4c4" : "#453f36";
  const divider = dark ? "#767676" : "#8a8377";
  const field = dark ? "#363636" : "#ece6dc";
  const fieldHover = dark ? "#454545" : "#ded6c9";
  const rowHover = dark ? "#2c2c2c" : "#f8f4ee";
  const toast = "#262626";
  const shared = themes[mode];
  const amber = "#ffc043";
  const green = dark ? shared.palette.success.main : "#2e7d32";
  const red = dark ? "#ff7369" : "#c62828";
  const accentText = dark ? "#ff8a65" : "#ab2f0f";
  const warningText = dark ? amber : "#8a5a00";
  const errorText = dark ? "#ff8a80" : "#b71c1c";
  const successText = dark ? "#81c784" : "#1b5e20";
  const { augmentColor } = createTheme({
    palette: { mode, contrastThreshold: 4.5 },
  }).palette;
  const keep = ({ main, light, dark }: PaletteColor, tint?: string) =>
    augmentColor({ color: { main, light, dark, tint } });
  const phone = "@media (max-width: 599.95px)";

  return createTheme(shared, {
    palette: {
      background: { default: dark ? "#1b1b1b" : "#f3efe8", paper },
      text: { primary: ink, secondary },
      divider,
      action: { hover: field, selected: fieldHover },
      primary: keep(shared.palette.primary, accentText),
      secondary: keep(shared.palette.secondary),
      info: keep(shared.palette.info),
      warning: keep(shared.palette.warning, warningText),
      success: augmentColor({ color: { main: green, tint: successText } }),
      error: augmentColor({ color: { main: red, tint: errorText } }),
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
            backgroundColor: toast,
            border: `1px solid ${dark ? divider : toast}`,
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
          "@media (prefers-reduced-motion: reduce)": {
            ".MuiSkeleton-root, .MuiSkeleton-root::after": {
              animation: "none",
            },
            ".MuiLinearProgress-dashed": { animation: "none" },
            ".MuiTabs-indicator": { transition: "none" },
          },
        },
      },
      MuiLink: { styleOverrides: { root: { color: accentText } } },
      MuiButtonBase: {
        defaultProps: { disableRipple: true, disableTouchRipple: true },
        styleOverrides: {
          root: {
            transition: "background-color .12s, opacity .12s",
            "&:active": { opacity: 0.78 },
            "&.Mui-focusVisible": {
              outline: `2px solid ${dark ? shared.palette.primary.main : accentText}`,
              outlineOffset: 2,
            },
            [`&.${INSET_FOCUS}`]: insetFocus,
          },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: "none" },
          outlined: { borderRadius: 12, borderWidth: BOLD_LINE },
          elevation3: {
            borderRadius: 16,
            boxShadow: dark
              ? `0 0 0 1px ${divider}`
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
          textPrimary: { color: accentText },
        },
      },
      MuiIconButton: { defaultProps: { color: "inherit" } },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            "&.Mui-selected, &.Mui-selected:hover": {
              backgroundColor: ink,
              color: dark ? "#000000" : "#ffffff",
            },
            "&.Mui-selected:hover": { backgroundColor: inkHover },
          },
        },
      },
      MuiSwitch: { styleOverrides: { root: { overflow: "visible" } } },
      MuiMenuItem: { styleOverrides: { root: insetFocus } },
      MuiListItemButton: { styleOverrides: { root: insetFocus } },
      MuiOutlinedInput: {
        styleOverrides: { notchedOutline: { borderWidth: BOLD_LINE } },
      },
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
              boxShadow: `inset 0 0 0 2px ${red}`,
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
              backgroundColor: paper,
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
            "& .MuiAlert-icon": { color: green },
          },
          standardWarning: {
            backgroundColor: dark ? "rgba(255, 192, 67, 0.14)" : "#fff4dc",
            color: ink,
            "& .MuiAlert-icon": { color: warningText },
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
      MuiTableRow: {
        styleOverrides: {
          root: {
            "&&.MuiTableRow-hover:hover": {
              backgroundColor: rowHover,
              "& .MuiButton-outlined": { backgroundColor: fieldHover },
            },
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { borderBottomColor: divider, borderBottomWidth: BOLD_LINE },
          head: { fontWeight: 700, color: secondary },
        },
      },
      MuiTabs: {
        defaultProps: {
          variant: "scrollable",
          scrollButtons: "auto",
          allowScrollButtonsMobile: true,
        },
        styleOverrides: { indicator: { backgroundColor: ink, height: 3 } },
      },
      MuiTab: {
        styleOverrides: {
          root: {
            ...insetFocus,
            textTransform: "none",
            fontWeight: 500,
            minHeight: 48,
            minWidth: 0,
            "&.Mui-selected": { color: ink },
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

const insetFocus = { "&&.Mui-focusVisible": { outlineOffset: -BOLD_LINE } };

export const WALLET_DESK: Record<PaletteMode, string> = {
  dark: "#0b0b0c",
  light: "#d8d0c4",
};

export const WIDGET_FRAME_BACKGROUND: Record<PaletteMode, string> = {
  dark: "#151515",
  light: "#ffffff",
};

export const browserThemes = {
  [Theme.Light]: createBrowserTheme(Theme.Light),
  [Theme.Dark]: createBrowserTheme(Theme.Dark),
};
