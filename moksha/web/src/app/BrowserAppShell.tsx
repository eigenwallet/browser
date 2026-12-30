import {
  Box,
  Button,
  IconButton,
  Paper,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  ArrowBack,
  History,
  NorthEast,
  ReceiptLong,
  SettingsOutlined,
  SwapHoriz,
} from "@mui/icons-material";
import {
  useEffect,
  useRef,
  type ComponentType,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { BitcoinIcon, MoneroIcon } from "gui-shared/components";
import ContentFrame, {
  ContentFrameBackdrop,
  GUTTER,
  PAGE_PANEL_ID,
} from "./ContentFrame";
import type { DiagnosticsPageProps } from "@/features/diagnostics/BrowserDiagnosticsPanel";
import {
  ToneDot,
  type Tone,
} from "@/features/diagnostics/diagnosticsCommonViews";
import { INSET_FOCUS } from "@/shared/ui/lines";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";
import AppWindow, { WINDOW_BAR_SX } from "./AppWindow";
import { STATUS_BAR_SX } from "./BrowserStatusBar";
import {
  FIRST_SETTINGS_TAB,
  HOME,
  PAGES,
  routeHref,
  routeTabId,
  SETTINGS_TABS,
  type AppPage,
  type PlainPage,
  type Route,
  type SettingsTab,
} from "./routes";
import { useHashRoute } from "./useHashRoute";
import { SetupTipDot } from "@/extension/setup/SetupTips";

const MAIN_TABS: {
  page: PlainPage;
  Icon: ComponentType<{ fontSize: "small" }>;
}[] = [
  { page: "swap", Icon: SwapHoriz },
  { page: "history", Icon: History },
  { page: "transactions", Icon: ReceiptLong },
  { page: "wallet", Icon: AccountBalanceWalletOutlined },
  { page: "withdraw", Icon: NorthEast },
];

const NODE_TABS: Partial<
  Record<SettingsTab, { icon: ReactElement; name: string }>
> = {
  bitcoin: {
    icon: <BitcoinIcon fontSize="small" sx={{ color: "#f7931a" }} />,
    name: "Bitcoin nodes",
  },
  monero: {
    icon: <MoneroIcon fontSize="small" sx={{ color: "primary.main" }} />,
    name: "Monero nodes",
  },
};

interface BrowserAppShellProps {
  walletReady: boolean;
  reopeningWallet?: boolean;
  walletScreensEnabled: boolean;
  headerNotice?: ReactNode;
  notices: ReactNode;
  setup: ((shown: boolean) => ReactNode) | null;
  history: ReactNode;
  transactions: ReactNode;
  wallet: ReactNode;
  withdraw: ReactNode;
  recovery: ReactNode;
  settings: Record<SettingsTab, ReactNode>;
  engineState: { tone: Tone; word: string };
  setupTipsOpen: boolean;
  diagnostics: (page: DiagnosticsPageProps) => ReactNode;
  statusBar: ReactNode;
  children: ReactNode;
}

const PAGE_MAX_WIDTH = 820;

const TAB_ROW_HEIGHT = 48;

const SETUP_MAX_WIDTH = 680;

const PAGE_AREA_SX = {
  position: "relative",
  flex: 1,
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
} as const;

const MAIN_SX = {
  position: "relative",
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflowX: "hidden",
  outline: "none",
} as const;

export function StartingAppShell() {
  return (
    <AppWindow>
      <Paper
        square
        elevation={0}
        data-testid="app-starting-tab-row"
        sx={WINDOW_BAR_SX}
      >
        <Box sx={{ height: TAB_ROW_HEIGHT }} />
      </Paper>
      <Box data-testid="app-starting-page" sx={PAGE_AREA_SX}>
        <ContentFrameBackdrop maxWidth={PAGE_MAX_WIDTH} />
      </Box>
      <Box data-testid="app-starting-status-bar" sx={STATUS_BAR_SX} />
    </AppWindow>
  );
}

export default function BrowserAppShell({
  walletReady,
  reopeningWallet = false,
  walletScreensEnabled,
  headerNotice = null,
  notices,
  setup,
  history,
  transactions,
  wallet,
  withdraw,
  recovery,
  settings,
  engineState,
  setupTipsOpen,
  diagnostics,
  statusBar,
  children,
}: BrowserAppShellProps) {
  const { shown, shownHash, back, open, navigate } = useHashRoute({
    walletReady,
    reopeningWallet,
    walletScreensEnabled,
    setupOpen: setup !== null,
  });
  const mainScrollRef = useRef<HTMLElement>(null);
  const previousHashRef = useRef(shownHash);

  useEffect(() => {
    if (previousHashRef.current === shownHash) return;

    previousHashRef.current = shownHash;
    mainScrollRef.current?.scrollTo({ top: 0 });
    const tab = document.activeElement?.closest('[role="tab"]');
    if (tab?.getAttribute("aria-selected") === "true") return;
    mainScrollRef.current?.focus();
  }, [shownHash]);

  const settingsOpen =
    shown.page === "settings" || shown.page === "diagnostics";
  const swap = shown.page === "swap";
  const setupShown = setup !== null && !settingsOpen;

  const previousSetupShownRef = useRef(setupShown);
  useEffect(() => {
    if (previousSetupShownRef.current === setupShown) return;

    previousSetupShownRef.current = setupShown;
    if (document.activeElement !== document.body) return;
    mainScrollRef.current?.focus();
  }, [setupShown]);
  const { fullWidth = false } = PAGES[shown.page];
  const pageTitle = back === undefined ? null : PAGES[shown.page].title;
  const hiddenHeading = pageTitle === null && (
    <Typography component="h1" sx={VISUALLY_HIDDEN}>
      {PAGES[shown.page].title}
    </Typography>
  );
  const tabId = routeTabId(shown);

  const tabsOfPage = (): ReactNode => {
    if (shown.page === "settings")
      return (
        <SettingsTabs
          current={shown.tab}
          engineState={engineState}
          setupTipsOpen={setupTipsOpen}
          open={open}
        />
      );
    if (back !== undefined) return null;
    return (
      <MainTabs
        current={shown.page}
        walletScreensEnabled={walletScreensEnabled}
        setupShown={setupShown}
        open={open}
      />
    );
  };

  const content = (
    route: Exclude<Route, { page: "diagnostics" }>,
  ): ReactNode => {
    switch (route.page) {
      case "swap":
        return (
          <>
            {notices}
            {children}
          </>
        );
      case "history":
        return history;
      case "transactions":
        return transactions;
      case "wallet":
        return wallet;
      case "withdraw":
        return withdraw;
      case "recovery":
        return recovery;
      case "settings":
        return settings[route.tab];
    }
  };

  const page = (tabs: ReactNode, pageContent: ReactNode) => (
    <>
      <TabRow
        back={back}
        settingsOpen={settingsOpen}
        setupTipsOpen={setupTipsOpen}
        open={open}
        navigate={navigate}
      >
        {tabs}
      </TabRow>

      <Box
        sx={{
          ...PAGE_AREA_SX,
          "@media (max-height: 600px)": {
            minHeight: setupShown ? "max-content" : 0,
          },
        }}
      >
        {!setupShown && (
          <>
            {!fullWidth && <ContentFrameBackdrop maxWidth={PAGE_MAX_WIDTH} />}
            <Box
              component="main"
              ref={mainScrollRef}
              tabIndex={-1}
              data-testid={
                swap ? "browser-primary-surface" : `app-page-${shown.page}`
              }
              sx={{ ...MAIN_SX, overflowY: "auto", px: fullWidth ? 0 : GUTTER }}
            >
              <ContentFrame
                maxWidth={fullWidth ? "none" : PAGE_MAX_WIDTH}
                tabId={tabId}
              >
                {hiddenHeading}
                {pageContent}
              </ContentFrame>
            </Box>
          </>
        )}
        {setup !== null && (
          <Box
            component="main"
            ref={setupShown ? mainScrollRef : undefined}
            tabIndex={-1}
            hidden={!setupShown}
            data-testid="app-setup-layer"
            sx={{
              ...MAIN_SX,
              display: setupShown ? "flex" : "none",
              flexDirection: "column",
              alignItems: "center",
              p: { xs: 1.5, sm: 2 },
            }}
          >
            <Box
              {...(setupShown &&
                tabId !== null && {
                  id: PAGE_PANEL_ID,
                  role: "tabpanel",
                  "aria-labelledby": tabId,
                })}
              sx={{
                width: "100%",
                maxWidth: SETUP_MAX_WIDTH,
                flex: 1,
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                gap: { xs: 1.5, sm: 2 },
              }}
            >
              {setupShown && (
                <>
                  {hiddenHeading}
                  {notices}
                </>
              )}
              {setup(setupShown)}
            </Box>
          </Box>
        )}
      </Box>
    </>
  );

  return (
    <AppWindow
      scrollable={setupShown}
      onHome={(event) => navigate(event, HOME)}
      headerEnd={
        <>
          {pageTitle !== null && (
            <Typography
              component="h1"
              data-testid="app-page-title"
              noWrap
              sx={{
                mr: "auto",
                ml: { xs: -0.75, sm: -1 },
                minWidth: 0,
                flexShrink: 100,
                fontSize: "inherit",
                color: "text.secondary",
              }}
            >
              <span aria-hidden="true">(</span>
              {pageTitle}
              <span aria-hidden="true">)</span>
            </Typography>
          )}
          {headerNotice}
        </>
      }
    >
          {shown.page === "diagnostics"
            ? diagnostics({
                section: shown.section,
                onSectionChange: (section) =>
                  open({ page: "diagnostics", section }),
                layout: ({ tabs, content: section }) => page(tabs, section),
              })
            : page(tabsOfPage(), content(shown))}
          {statusBar}
    </AppWindow>
  );
}

function TabRow({
  back,
  settingsOpen,
  setupTipsOpen,
  open,
  navigate,
  children,
}: {
  back: Route | undefined;
  settingsOpen: boolean;
  setupTipsOpen: boolean;
  open: (route: Route) => void;
  navigate: (event: MouseEvent, route: Route) => void;
  children: ReactNode;
}) {
  const backLabel =
    back === undefined || back.page === "swap"
      ? "Home"
      : PAGES[back.page].title;
  return (
    <Paper
      component="nav"
      square
      elevation={0}
      aria-label="Wallet"
      data-testid="app-tab-row"
      sx={WINDOW_BAR_SX}
    >
      <Box
        sx={{
          height: TAB_ROW_HEIGHT,
          display: "flex",
          alignItems: "center",
          minWidth: 0,
        }}
      >
        {back !== undefined && (
          <Button
            color="inherit"
            data-testid="app-page-back"
            className={INSET_FOCUS}
            aria-label={`Back to ${backLabel}`}
            href={routeHref(back)}
            onClick={(event) => navigate(event, back)}
            startIcon={<ArrowBack />}
            sx={{
              flex: "none",
              alignSelf: "stretch",
              pl: 1,
              pr: 2,
              mr: 0.5,
              borderRadius: 0,
              borderRight: "1px solid",
              borderColor: "divider",
              textTransform: "none",
            }}
          >
            {backLabel}
          </Button>
        )}
        <Box sx={{ flex: 1, minWidth: 0 }}>{children}</Box>
        <Tooltip title="Settings">
          <IconButton
            color="inherit"
            data-testid="app-settings-open"
            aria-label={
              setupTipsOpen ? "Settings, setup tips open" : "Settings"
            }
            aria-pressed={settingsOpen}
            onClick={() => open(settingsOpen ? HOME : FIRST_SETTINGS_TAB)}
            sx={{
              flex: "none",
              ml: 1,
              ...(settingsOpen && {
                bgcolor: "text.primary",
                color: "background.paper",
                "&:hover": { bgcolor: "text.primary" },
              }),
            }}
          >
            <SettingsOutlined />
            {setupTipsOpen && (
              <Box
                component="span"
                sx={{
                  position: "absolute",
                  top: 6,
                  right: 6,
                  display: "flex",
                  borderRadius: "50%",
                  boxShadow: (theme) =>
                    `0 0 0 2px ${theme.palette.background.paper}`,
                }}
              >
                <SetupTipDot />
              </Box>
            )}
          </IconButton>
        </Tooltip>
      </Box>
    </Paper>
  );
}

function MainTabs({
  current,
  walletScreensEnabled,
  setupShown,
  open,
}: {
  current: AppPage;
  walletScreensEnabled: boolean;
  setupShown: boolean;
  open: (route: Route) => void;
}) {
  const disabled = (page: PlainPage) =>
    setupShown
      ? page !== "wallet"
      : PAGES[page].needsWallet === true && !walletScreensEnabled;
  return (
    <Tabs
      value={current}
      onChange={(_, page: PlainPage) => open({ page })}
      aria-label="Pages"
    >
      {MAIN_TABS.map(({ page, Icon }) => (
        <Tab
          key={page}
          value={page}
          id={routeTabId({ page }) ?? undefined}
          aria-controls={PAGE_PANEL_ID}
          data-testid={`app-tab-${page}`}
          label={PAGES[page].title}
          icon={<Icon fontSize="small" />}
          iconPosition="start"
          disabled={disabled(page)}
        />
      ))}
    </Tabs>
  );
}

function SettingsTabs({
  current,
  engineState,
  setupTipsOpen,
  open,
}: {
  current: SettingsTab;
  engineState: { tone: Tone; word: string };
  setupTipsOpen: boolean;
  open: (route: Route) => void;
}) {
  const tipsDot = (tab: SettingsTab) => tab === "appearance" && setupTipsOpen;
  const tabName = (tab: SettingsTab, label: string) => {
    if (tab === "engine") return `${label}, ${engineState.word.toLowerCase()}`;
    if (tipsDot(tab)) return `${label}, setup tips open`;
    return NODE_TABS[tab]?.name;
  };
  const engineIcon = (
    <Box
      component="span"
      sx={{ width: 20, display: "grid", placeItems: "center" }}
    >
      <ToneDot tone={engineState.tone} />
    </Box>
  );
  return (
    <Tabs
      value={current}
      onChange={(_, tab: SettingsTab) => open({ page: "settings", tab })}
      aria-label="Settings sections"
    >
      {SETTINGS_TABS.map(({ tab, label }) => (
        <Tab
          key={tab}
          value={tab}
          id={routeTabId({ page: "settings", tab }) ?? undefined}
          aria-controls={PAGE_PANEL_ID}
          data-testid={`settings-tab-${tab}`}
          aria-label={tabName(tab, label)}
          label={
            tipsDot(tab) ? (
              <Box
                component="span"
                sx={{ display: "flex", alignItems: "center", gap: 0.75 }}
              >
                {label}
                <SetupTipDot />
              </Box>
            ) : (
              label
            )
          }
          icon={tab === "engine" ? engineIcon : NODE_TABS[tab]?.icon}
          iconPosition="start"
        />
      ))}
    </Tabs>
  );
}
