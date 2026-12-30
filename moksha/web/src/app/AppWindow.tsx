import { Box, ButtonBase, Link, Paper, Typography } from "@mui/material";
import type { MouseEvent, ReactNode } from "react";
import EigenwalletMark from "@/shared/ui/EigenwalletMark";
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
  scrollable = false,
  children = null,
}: {
  onHome?: (event: MouseEvent) => void;
  headerEnd?: ReactNode;
  scrollable?: boolean;
  children?: ReactNode;
}) {
  const version = import.meta.env.VITE_MOKSHA_VERSION;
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
            overflowX: "hidden",
            overflowY: scrollable ? "auto" : "hidden",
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
              <Link
                href={`https://github.com/eigenwallet/browser/releases/tag/moksha-${version}`}
                target="_blank"
                rel="noopener"
                title={`View Eigenwallet ${version} on GitHub`}
                color="text.secondary"
                underline="hover"
                sx={{ justifySelf: "start", fontSize: 13, py: 1 }}
              >
                v{version}
              </Link>
              <Box sx={{ display: "flex" }}>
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
                  <EigenwalletMark size={22} />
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
