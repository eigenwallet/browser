import {
  createTheme,
  ThemeProvider,
  useTheme,
  type Theme,
} from "@mui/material/styles";
import { createContext, useContext, useMemo, type ReactNode } from "react";

function withLargerControls(theme: Theme): Theme {
  return createTheme(theme, {
    components: {
      MuiButton: {
        styleOverrides: {
          root: {
            "&.MuiButton-sizeMedium": { minHeight: 44, paddingInline: 20 },
            "&.MuiButton-sizeMedium.MuiButton-text": { paddingInline: 10 },
            "&.MuiButton-sizeSmall": { minHeight: 37, paddingInline: 12 },
            "&.MuiButton-sizeSmall.MuiButton-text": { paddingInline: 6 },
          },
        },
      },
      MuiIconButton: {
        styleOverrides: { sizeSmall: { padding: 8 } },
      },
      MuiToggleButton: {
        styleOverrides: {
          sizeSmall: { minHeight: 37, paddingInline: 12 },
          sizeMedium: { minHeight: 44, paddingInline: 16 },
        },
      },
    },
  });
}

const PageTheme = createContext<Theme | null>(null);

export function WalletWindowTheme({ children }: { children: ReactNode }) {
  const page = useTheme();
  const larger = useMemo(() => withLargerControls(page), [page]);
  return (
    <PageTheme.Provider value={page}>
      <ThemeProvider theme={larger}>{children}</ThemeProvider>
    </PageTheme.Provider>
  );
}

export function BaseControls({ children }: { children: ReactNode }) {
  const page = useContext(PageTheme);
  if (page === null) return children;
  return <ThemeProvider theme={page}>{children}</ThemeProvider>;
}
