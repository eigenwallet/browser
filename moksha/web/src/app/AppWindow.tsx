import { Box, ButtonBase, Paper, Typography } from "@mui/material";
import type { MouseEvent, ReactNode } from "react";
import { BOLD_LINE } from "@/shared/ui/lines";
import PageBackground from "@/shared/ui/PageBackground";
import { GUTTER } from "./ContentFrame";
import { WALLET_DESK } from "./theme";
import { WalletWindowTheme } from "./walletWindowTheme";

const WINDOW_WIDTH = 1000;
const WINDOW_HEIGHT = 760;

export const WINDOW_BAR_SX = {
  flexShrink: 0,
  minWidth: 0,
  px: GUTTER,
  borderBottom: "1px solid",
  borderColor: "divider",
  zIndex: 2,
} as const;

export default function AppWindow({
  onHome,
  headerEnd = null,
  children = null,
}: {
  onHome?: (event: MouseEvent) => void;
  headerEnd?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Box
      data-testid="app-desk"
      sx={{
        height: "100dvh",
        display: "grid",
        gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
        placeItems: "center",
        p: { xs: 0, sm: 2 },
        overflow: "hidden",
        bgcolor: (theme) => WALLET_DESK[theme.palette.mode],
      }}
    >
      <PageBackground color={(theme) => WALLET_DESK[theme.palette.mode]} />
      <WalletWindowTheme>
        <Box
          data-testid="browser-app"
          sx={{
            width: "100%",
            height: "100%",
            maxWidth: { sm: WINDOW_WIDTH },
            maxHeight: { sm: WINDOW_HEIGHT },
            minWidth: 0,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            bgcolor: "background.default",
            border: { xs: 0, sm: `${BOLD_LINE}px solid` },
            borderColor: { sm: "divider" },
            borderRadius: { xs: 0, sm: 4 },
            boxShadow: { xs: "none", sm: "0 24px 60px rgba(0, 0, 0, 0.45)" },
          }}
        >
          <Paper component="header" square elevation={0} sx={WINDOW_BAR_SX}>
            <Box
              sx={{
                minHeight: 52,
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
                alignItems: "center",
                py: 0.5,
                columnGap: { xs: 0.75, sm: 1 },
                minWidth: 0,
              }}
            >
              <Box sx={{ gridColumn: 2, display: "flex" }}>
                <ButtonBase
                  component="a"
                  href="#"
                  data-testid="app-home"
                  aria-label="Eigenwallet home"
                  onClick={onHome}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 1,
                    px: 1,
                    py: 0.5,
                    borderRadius: 2,
                    color: "text.primary",
                    textDecoration: "none",
                  }}
                >
                  <EigenwalletMark />
                  <Typography component="span" fontWeight={700} noWrap>
                    Eigenwallet
                  </Typography>
                </ButtonBase>
              </Box>
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  gap: { xs: 0.75, sm: 1 },
                  minWidth: 0,
                }}
              >
                {headerEnd}
              </Box>
            </Box>
          </Paper>
          {children}
        </Box>
      </WalletWindowTheme>
    </Box>
  );
}

function EigenwalletMark() {
  return (
    <Box
      component="svg"
      aria-hidden
      viewBox="-21 -7.5 90 90"
      sx={{ width: 22, height: 22, flex: "none" }}
    >
      <path
        d="M1.59595 2.77003L12.7195 7.39573L35.978 66.3734L46.5959 71.77"
        fill="none"
        stroke="currentColor"
        strokeWidth={6}
      />
      <path
        d="M3.59595 71.77L22.5959 32.77"
        fill="none"
        stroke="currentColor"
        strokeWidth={8}
      />
    </Box>
  );
}

export function WindowPage({
  testId,
  maxWidth,
  children,
}: {
  testId: string;
  maxWidth: number | string;
  children: ReactNode;
}) {
  return (
    <AppWindow>
      <Box
        component="main"
        data-testid={testId}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          display: "flex",
          px: 2,
          py: 5,
        }}
      >
        <Box sx={{ width: "100%", maxWidth, m: "auto" }}>{children}</Box>
      </Box>
    </AppWindow>
  );
}
