import {
  Box,
  Button,
  IconButton,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Tooltip,
  Typography,
} from "@mui/material";
import { ChevronRight, SettingsOutlined } from "@mui/icons-material";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { alpha } from "@mui/material/styles";
import ContentFrame, { ContentFrameBackdrop } from "./ContentFrame";
import orangefrenLogo from "./assets/orangefren-eigenwallet-logo.png";
import eigenwalletWordmark from "./assets/eigenwallet-wordmark.svg";
import { swapTutorialAnchor } from "./swapTutorial";

export type AppPage = "swap" | "wallet" | "settings" | "diagnostics";

export function appPageFromHash(hash: string, walletControls = true): AppPage {
  switch (hash) {
    case "#wallet":
      return walletControls ? "wallet" : "swap";
    case "#settings":
      return walletControls ? "settings" : "swap";
    case "#diagnostics":
      return walletControls ? "diagnostics" : "swap";
    default:
      return "swap";
  }
}

interface BrowserAppShellProps {
  walletControls?: boolean;
  walletReady: boolean;
  reopeningWallet?: boolean;
  balance: ReactNode;
  headerNotice?: ReactNode;
  walletConnection?: ReactNode;
  belowHeader?: ReactNode;
  approvalPanel?: ReactNode;
  notices: ReactNode;
  walletPanel: ReactNode;
  onOpenWallet?: () => void;
  settingsPanel: ReactNode;
  diagnosticsPanel: ReactNode;
  children: ReactNode;
}

export const PAGE_MAX_WIDTH = 820;

export default function BrowserAppShell({
  walletControls = true,
  walletReady,
  reopeningWallet = false,
  balance,
  headerNotice = null,
  walletConnection = null,
  belowHeader = null,
  approvalPanel = null,
  notices,
  walletPanel,
  onOpenWallet,
  settingsPanel,
  diagnosticsPanel,
  children,
}: BrowserAppShellProps) {
  const mainScrollRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [page, setPage] = useState<AppPage>(() =>
    typeof window === "undefined"
      ? "swap"
      : appPageFromHash(window.location.hash, walletControls),
  );
  const previousPageRef = useRef(page);
  const walletIsReadyOrReopening = walletReady || reopeningWallet;
  const [walletWasReady, setWalletWasReady] = useState(
    walletIsReadyOrReopening,
  );
  if (walletIsReadyOrReopening !== walletWasReady) {
    setWalletWasReady(walletIsReadyOrReopening);
    if (walletReady) setPage("swap");
  }

  useEffect(() => {
    if (page !== "swap" || window.location.hash === "") return;

    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  }, [page]);

  useEffect(() => {
    const handleHashChange = () => {
      setPage(appPageFromHash(window.location.hash, walletControls));
    };
    handleHashChange();
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [walletControls]);

  useEffect(() => {
    if (previousPageRef.current === page) return;

    previousPageRef.current = page;
    mainScrollRef.current?.scrollTo({ top: 0 });
    mainScrollRef.current?.focus();
  }, [page]);

  const navigate = (event: MouseEvent, nextPage: AppPage) => {
    event.preventDefault();
    const hash = nextPage === "swap" ? "" : `#${nextPage}`;
    if (window.location.hash !== hash) window.location.hash = hash;
  };

  const pages: Record<
    Exclude<AppPage, "swap">,
    { title: string; content: ReactNode }
  > = {
    wallet: { title: "Wallet", content: walletPanel },
    settings: {
      title: "Settings",
      content: (
        <>
          {settingsPanel}
          <Button
            color="inherit"
            data-testid="app-diagnostics-open"
            href="#diagnostics"
            onClick={(event) => navigate(event, "diagnostics")}
            startIcon={<DiagnosticsIcon />}
            endIcon={<ChevronRight />}
            sx={{
              minHeight: 48,
              px: 2,
              justifyContent: "flex-start",
              textTransform: "none",
              fontWeight: 700,
              borderRadius: 3,
              bgcolor: "action.hover",
              "&:hover": { bgcolor: "action.selected" },
              "& .MuiButton-endIcon": { ml: "auto" },
            }}
          >
            Diagnostics, sync and logs
          </Button>
        </>
      ),
    },
    diagnostics: {
      title: "Diagnostics",
      content: diagnosticsPanel,
    },
  };
  const activePage = page === "swap" ? null : pages[page];
  const headerMaxWidth =
    import.meta.env.VITE_FIREFOX_EXTENSION === true ? 1080 : "60rem";
  const backTo: AppPage = page === "diagnostics" ? "settings" : "swap";
  const walletButton = (
    <Button
      {...swapTutorialAnchor("wallet")}
      color="inherit"
      data-testid="app-wallet-open"
      aria-label="Open wallet"
      href={onOpenWallet == null ? "#wallet" : undefined}
      onClick={(event) =>
        onOpenWallet == null ? navigate(event, "wallet") : onOpenWallet()
      }
      disabled={!walletReady && onOpenWallet == null}
      startIcon={<WalletIcon />}
      sx={{
        minWidth: 0,
        maxWidth: { xs: 152, sm: 220 },
        px: { xs: 1, sm: 1.5 },
        "@media (max-width: 419px)": {
          "& .MuiButton-startIcon": { display: "none" },
        },
        minHeight: 40,
        bgcolor: "action.hover",
        borderRadius: 999,
        textTransform: "none",
        "&:hover": { bgcolor: "action.selected" },
      }}
    >
      <Box sx={{ minWidth: 0, textAlign: "left" }}>
        <Typography variant="caption" component="div" fontWeight={700} noWrap>
          {walletReady ? balance : "No wallet"}
        </Typography>
      </Box>
    </Button>
  );
  const backLabel =
    backTo === "settings"
      ? "Back to settings"
      : import.meta.env.VITE_FIREFOX_EXTENSION === true
        ? "Back to home"
        : "Back to swap";

  return (
    <Box
      data-testid="browser-app"
      sx={{
        width: "100%",
        height: "100dvh",
        minWidth: 0,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        bgcolor: "background.default",
      }}
    >
      <Paper
        component="header"
        square
        elevation={0}
        sx={{
          flexShrink: 0,
          minWidth: 0,
          minHeight: 64,
          px: { xs: 1.5, sm: 3, lg: 4 },
          display: "flex",
          alignItems: "center",
          borderBottom: "1px solid",
          ...(walletControls
            ? { borderColor: "divider" }
            : {
                bgcolor: (theme) => alpha(theme.palette.text.primary, 0.055),
                borderColor: (theme) => alpha(theme.palette.text.primary, 0.12),
                backgroundImage: "none",
              }),
          zIndex: 2,
        }}
      >
        <Box
          sx={{
            width: "100%",
            maxWidth: headerMaxWidth,
            mx: "auto",
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
            alignItems: "center",
            py: 1,
            columnGap: { xs: 0.75, sm: 1 },
            minWidth: 0,
            "& .MuiIconButton-root": {
              width: 40,
              height: 40,
              bgcolor: "action.hover",
              "&:hover": { bgcolor: "action.selected" },
            },
          }}
        >
          <Box
            sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}
          >
            {headerNotice}
          </Box>
          {walletControls ? (
            <Box
              component="a"
              href="#"
              data-testid="app-home-wordmark"
              aria-label="eigenwallet"
              onClick={(event) => navigate(event, "swap")}
              sx={{
                display: "block",
                height: { xs: 28, sm: 32 },
                aspectRatio: "90.38 / 40.33",
                bgcolor: "text.primary",
                mask: `url(${eigenwalletWordmark}) center / contain no-repeat`,
                "@media (max-width: 359px)": { display: "none" },
              }}
            />
          ) : (
            <Box
              component="a"
              href="#"
              data-testid="app-site-logo"
              aria-label="Orange Fren and eigenwallet"
              onClick={(event) => navigate(event, "swap")}
              sx={{ display: "block" }}
            >
              <Box
                component="img"
                src={orangefrenLogo}
                alt=""
                sx={{
                  display: "block",
                  height: { xs: 22, sm: 32 },
                  width: "auto",
                }}
              />
            </Box>
          )}
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: { xs: 0.75, sm: 1 },
              minWidth: 0,
            }}
          >
            {walletControls ? (
              walletButton
            ) : (
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  minWidth: 0,
                  borderRadius: 999,
                  bgcolor: "action.hover",
                  "& .MuiButton-root": {
                    bgcolor: "transparent",
                    "&:hover": { bgcolor: "action.selected" },
                  },
                }}
              >
                {walletConnection}
                {walletButton}
              </Box>
            )}

            {walletControls && (
              <Tooltip title="Settings">
                <IconButton
                  data-testid="app-settings-open"
                  aria-label="Open settings"
                  href="#settings"
                  onClick={(event) => navigate(event, "settings")}
                >
                  <SettingsOutlined />
                </IconButton>
              </Tooltip>
            )}
          </Box>
        </Box>
      </Paper>
      <Box
        data-scrolled={scrolled}
        sx={{
          display: "contents",
          "&[data-scrolled='true'] [data-hide-on-scroll]": {
            visibility: "hidden",
          },
        }}
      >
        {belowHeader}
      </Box>

      <Box
        sx={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {import.meta.env.VITE_FIREFOX_EXTENSION === true && (
          <ContentFrameBackdrop maxWidth={PAGE_MAX_WIDTH} />
        )}
        <Box
          component="main"
          ref={mainScrollRef}
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 8)}
          tabIndex={-1}
          data-testid={
            page === "swap" ? "browser-primary-surface" : `app-page-${page}`
          }
          sx={{
            position: "relative",
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            overflowY: "auto",
            overflowX: "hidden",
            outline: "none",
            px: { xs: 1.5, sm: 3, lg: 4 },
            pt: belowHeader != null ? { xs: 0, sm: 6 } : 0,
            "&:focus-visible": {
              outline: "2px solid",
              outlineColor: "primary.main",
              outlineOffset: "-2px",
            },
          }}
        >
          <ContentFrame maxWidth={PAGE_MAX_WIDTH}>
            {approvalPanel}
            <Box
              hidden={approvalPanel !== null}
              sx={{ display: approvalPanel !== null ? "none" : "contents" }}
            >
              {activePage == null ? (
                <>
                  {notices}
                  {children}
                </>
              ) : (
                <>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                    <Tooltip title={backLabel}>
                      <IconButton
                        data-testid="app-page-back"
                        aria-label={backLabel}
                        href={backTo === "swap" ? "#" : `#${backTo}`}
                        onClick={(event) => navigate(event, backTo)}
                        sx={{
                          width: 40,
                          height: 40,
                          bgcolor: "action.hover",
                          "&:hover": { bgcolor: "action.selected" },
                        }}
                      >
                        <BackIcon />
                      </IconButton>
                    </Tooltip>
                    <Typography component="h1" variant="h4">
                      {activePage.title}
                    </Typography>
                  </Box>
                  {activePage.content}
                </>
              )}
            </Box>
          </ContentFrame>
        </Box>
      </Box>
    </Box>
  );
}

function SvgIcon({ children }: { children: ReactNode }) {
  return (
    <Box
      component="svg"
      viewBox="0 0 24 24"
      aria-hidden="true"
      sx={{ width: "1em", height: "1em", fill: "none", stroke: "currentColor" }}
    >
      {children}
    </Box>
  );
}

function WalletIcon() {
  return (
    <SvgIcon>
      <path
        strokeWidth="1.8"
        d="M4 7.5h15a1 1 0 0 1 1 1v10H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2h12"
      />
      <path strokeWidth="1.8" d="M16 11h4v4h-4a2 2 0 1 1 0-4Z" />
    </SvgIcon>
  );
}

function DiagnosticsIcon() {
  return (
    <SvgIcon>
      <path
        strokeWidth="1.8"
        strokeLinecap="round"
        d="M4.5 20V10m5 10V6m5 14v-7m5 7V4"
      />
    </SvgIcon>
  );
}

function BackIcon() {
  return (
    <SvgIcon>
      <path
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="m13 18-6-6 6-6M7 12h10"
      />
    </SvgIcon>
  );
}
