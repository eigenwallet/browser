import { Alert, Box, Button, Tooltip, Typography } from "@mui/material";
import ReasonButton from "@/shared/ui/ReasonButton";
import ActionButton from "@/shared/ui/ActionButton";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";
import { Add, ArrowOutward, OpenInNew } from "@mui/icons-material";
import { useRef, useState, type ReactNode } from "react";
import { settingsHash } from "@/app/routes";
import { openWaitingStep } from "@/engine-client/engine";
import { ToneDot, type Tone } from "@/features/diagnostics/diagnosticsCommonViews";
import {
  DataTable,
  NARROW_TABLE,
  type DataColumn,
} from "@/shared/ui/DataTable";
import { extensionApi } from "@/shared/lib/extensionApi";
import { useBrowserSelector } from "@/state/store";
import { selectEngineLifecycle } from "@/state/engineSlice";
import { selectPreRunStartFlow } from "@/state/swapsSlice";
import {
  selectConnectedWebsites,
  selectSetupRowSite,
  type WebsiteMaker,
} from "@/state/websitesSlice";
import {
  openExtensionSite,
  usePreferredSwapSite,
} from "@/extension/sites/extensionSite";
import { reloadTabsText, useSwapSites } from "@/extension/sites/useSwapSites";
import { ENGINE_STOPPED_TITLE } from "@/features/engine-status/engineStopped";
import {
  swapSiteRows,
  type SiteAction,
  type SiteLinkRow,
  type SwapSiteRow,
} from "./swapSiteRows";

const INTRO = "Go to one of these pages to start a swap.";

const ACTIONS: Record<
  Exclude<SiteAction, "finish">,
  { label: string; icon: ReactNode }
> = {
  swap: { label: "Swap", icon: <ArrowOutward /> },
  goToTab: { label: "Go to tab", icon: <ArrowOutward /> },
  open: { label: "Open site", icon: <OpenInNew /> },
};

const host = (origin: string) => new URL(origin).host;

const STATUS_WIDTH = 192;
const ACTION_WIDTH = 168;

const ROW_BUTTON_SX = {
  width: 136,
  minWidth: 0,
  whiteSpace: "nowrap",
  [NARROW_TABLE]: { "& .MuiButton-endIcon": { display: "none" } },
} as const;

export default function SwapSites({
  idle,
}: {
  idle: boolean;
}) {
  const { sites, error: listError } = useSwapSites();
  const connected = useBrowserSelector(selectConnectedWebsites);
  const setupSite = useBrowserSelector(selectSetupRowSite);
  const settingUp = useBrowserSelector(
    (state) =>
      selectSetupRowSite(state) !== null ||
      selectPreRunStartFlow(state) !== null,
  );
  const setupOrigin = useBrowserSelector((state) => {
    const step = selectPreRunStartFlow(state)?.request.step;
    if (step?.type !== "Approve") return null;
    return step.content.context.website_origin ?? null;
  });
  const engineRunning = useBrowserSelector(
    (state) => selectEngineLifecycle(state).phase !== "dead",
  );
  const defaultOrigin = usePreferredSwapSite();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listed = sites ?? (!settingUp || listError === null ? null : []);
  const rows =
    listed === null
      ? null
      : swapSiteRows({
          sites: listed,
          connected,
          setup: settingUp ? { site: setupSite, origin: setupOrigin } : null,
          engineRunning,
          defaultOrigin,
          privateContext: extensionApi().extension.inIncognitoContext,
        });

  const running = useRef(false);
  const open = async (row: SiteLinkRow) => {
    if (running.current) return;
    running.current = true;
    setOpening(row.key);
    setError(null);
    try {
      await openExtensionSite(row.origin, row.privateWindow);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      running.current = false;
      setOpening(null);
    }
  };

  return (
    <Box
      data-testid={idle ? "extension-dashboard" : "swap-sites"}
      sx={{ display: "grid", gap: 3 }}
    >
      <Box sx={{ display: "grid", gap: 1.5, containerType: "inline-size" }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 2,
          }}
        >
          <Box
            sx={{
              minWidth: 0,
              display: "flex",
              flexWrap: "wrap",
              alignItems: "baseline",
              columnGap: 1,
            }}
          >
            <Typography component="h2" fontWeight={700}>
              Swap sites
            </Typography>
            <Typography
              component="span"
              variant="body2"
              color="text.secondary"
              aria-hidden
            >
              ▸
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {INTRO}
            </Typography>
          </Box>
          <Box
            sx={
              rows?.length
                ? { display: "none", [NARROW_TABLE]: { display: "block" } }
                : undefined
            }
          >
            <AddSiteButton narrow />
          </Box>
        </Box>
        {listError !== null && (
          <Typography role="alert" color="error.main">
            {listError}
          </Typography>
        )}
        {rows === null && listError === null && (
          <Typography role="status" color="text.secondary">
            Loading swap sites…
          </Typography>
        )}
        {rows !== null && rows.length > 0 && (
          <SiteTable rows={rows} opening={opening} onOpen={open} />
        )}
        {rows?.length === 0 && listError === null && (
          <Typography color="text.secondary">No swap sites.</Typography>
        )}
        {error !== null && <Alert severity="error">{error}</Alert>}
      </Box>
    </Box>
  );
}

function SiteTable({
  rows,
  opening,
  onOpen,
}: {
  rows: SwapSiteRow[];
  opening: string | null;
  onOpen: (row: SiteLinkRow) => void;
}) {
  const columns: DataColumn<SwapSiteRow>[] = [
    {
      key: "site",
      title: "Site",
      render: (row) => <SiteLine row={row} />,
      narrow: { gridColumn: 1, gridRow: 1 },
    },
    {
      key: "status",
      title: "Status",
      hideTitle: true,
      width: `${STATUS_WIDTH}px`,
      render: (row) => <SiteStatus row={row} />,
      narrow: { gridColumn: 1, gridRow: 2, minWidth: 0 },
    },
    {
      key: "action",
      title: "Action",
      hideTitle: true,
      headerAction: <AddSiteButton narrow={false} />,
      width: `${ACTION_WIDTH}px`,
      align: "right",
      render: (row) =>
        row.action === "finish" ? (
          <FinishInPopupButton testId="swap-site-action" />
        ) : (
          <SiteButton
            row={row}
            busy={opening === row.key}
            onClick={() => onOpen(row)}
          />
        ),
      narrow: { gridColumn: 2, gridRow: "1 / span 2" },
    },
  ];
  return (
    <DataTable
      label="Swap sites"
      columns={columns}
      rows={rows}
      rowKey={(row) => row.key}
      rowTestId={() => "swap-site-row"}
      narrowColumns="minmax(0, 1fr) auto"
    />
  );
}

const FADE = 24;
const FADE_MASK = `linear-gradient(to right, #000 calc(100% - ${FADE}px), transparent)`;

function SiteLine({ row }: { row: SwapSiteRow }) {
  return (
    <Box
      title={row.origin ?? undefined}
      sx={{ display: "flex", alignItems: "baseline", minWidth: 0 }}
    >
      <Typography
        fontWeight={700}
        data-testid="swap-site-host"
        sx={{
          flex: "0 1 auto",
          minWidth: 0,
          overflow: "hidden",
          whiteSpace: "nowrap",
          pr: `${FADE}px`,
          maskImage: FADE_MASK,
          WebkitMaskImage: FADE_MASK,
        }}
      >
        {row.origin === null ? "Swap setup" : host(row.origin)}
      </Typography>
      {row.privateWindow === true && (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid="swap-site-private"
          sx={{ flex: "none", whiteSpace: "nowrap", ml: 0.5 }}
        >
          Private window
        </Typography>
      )}
    </Box>
  );
}

const headControlSx = {
  "&.MuiButton-sizeSmall": { minHeight: 0 },
  py: 0.25,
  my: -0.5,
  whiteSpace: "nowrap",
  "& .MuiButton-startIcon > svg": { fontSize: 18 },
};

function AddSiteButton({ narrow }: { narrow: boolean }) {
  return (
    <Button
      size="small"
      startIcon={<Add />}
      href={settingsHash("sites")}
      data-testid={narrow ? "swap-sites-add-narrow" : "swap-sites-add"}
      sx={headControlSx}
    >
      Add a site
    </Button>
  );
}

export function FinishInPopupButton({ testId }: { testId: string }) {
  const engineRunning = useBrowserSelector(
    (state) => selectEngineLifecycle(state).phase !== "dead",
  );
  return (
    <ActionButton
      variant="contained"
      size="small"
      disabledReason={engineRunning ? null : ENGINE_STOPPED_TITLE}
      onInvoke={openWaitingStep}
      aria-label="Finish the swap setup in the popup"
      data-testid={testId}
      sx={ROW_BUTTON_SX}
    >
      Finish in popup
    </ActionButton>
  );
}

const TONE: Record<SwapSiteRow["state"], Tone> = {
  setup: "success",
  connected: "success",
  reload: "warning",
  closed: "disabled",
};

const STATUS_TEXT: Record<SwapSiteRow["state"], string> = {
  setup: "Setting up a swap",
  connected: "Connected",
  reload: "Reload needed",
  closed: "Not open",
};

function SiteStatus({ row }: { row: SwapSiteRow }) {
  const maker = row.maker === null ? null : makerText(row.maker);
  const line = (
    <Typography
      component="div"
      noWrap
      fontWeight={500}
      data-testid="swap-site-state"
      title={maker ?? undefined}
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        color: row.state === "reload" ? "warning.tint" : undefined,
      }}
    >
      <ToneDot tone={TONE[row.state]} />
      <Box
        component="span"
        sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}
      >
        {STATUS_TEXT[row.state]}
        {row.state === "setup" && <SettingUpDots />}
        {row.state === "reload" && (
          <Box component="span" sx={VISUALLY_HIDDEN}>
            : {reloadTabsText(row.unreachedTabs)}
          </Box>
        )}
        {maker !== null && (
          <Box component="span" sx={VISUALLY_HIDDEN}>
            . {maker}
          </Box>
        )}
      </Box>
    </Typography>
  );
  if (row.state !== "reload") return line;
  return (
    <Tooltip title={reloadTabsText(row.unreachedTabs)} describeChild>
      {line}
    </Tooltip>
  );
}

const makerText = (maker: WebsiteMaker | "several") =>
  maker === "several"
    ? "Several makers"
    : `Maker ${maker.label}, peer ID ${maker.peerId}`;

function SettingUpDots() {
  return (
    <Box
      component="span"
      aria-hidden
      data-testid="swap-site-setup-dots"
      sx={{
        "& > span": { opacity: 1 },
        "@media (prefers-reduced-motion: no-preference)": {
          "@keyframes swap-site-dot": {
            "0%, 100%": { opacity: 0.2 },
            "40%": { opacity: 1 },
          },
          "& > span": { animation: "swap-site-dot 1.2s ease-in-out infinite" },
          "& > span:nth-of-type(2)": { animationDelay: "0.2s" },
          "& > span:nth-of-type(3)": { animationDelay: "0.4s" },
        },
      }}
    >
      <span>.</span>
      <span>.</span>
      <span>.</span>
    </Box>
  );
}

function SiteButton({
  row,
  busy,
  onClick,
}: {
  row: SiteLinkRow;
  busy: boolean;
  onClick: () => void;
}) {
  const { label, icon } = ACTIONS[row.action];
  return (
    <ReasonButton
      variant={row.primary ? "contained" : "outlined"}
      size="small"
      endIcon={icon}
      disabledReason={row.blocked}
      busy={busy}
      onClick={onClick}
      data-testid="swap-site-action"
      aria-label={`${label}: ${host(row.origin)}${row.privateWindow ? ", private window" : ""}`}
      sx={ROW_BUTTON_SX}
    >
      {label}
    </ReasonButton>
  );
}
