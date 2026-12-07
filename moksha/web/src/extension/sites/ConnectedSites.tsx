import {
  Box,
  Button,
  IconButton,
  Radio,
  Switch,
  Tooltip,
  Typography,
} from "@mui/material";
import { AddOutlined, ArrowOutward } from "@mui/icons-material";
import { useRef, useState } from "react";
import { DataTable, type DataColumn } from "@/shared/ui/DataTable";
import { SettingRow } from "@/features/settings/SettingRow";
import AddWebsiteDialog from "./AddWebsiteDialog";
import { extensionApi } from "@/shared/lib/extensionApi";
import { setWebsiteAccess } from "./websiteAccess";
import { openExtensionSite } from "./extensionSite";
import {
  reloadTabsText,
  swapSiteKey,
  useSwapSites,
  type SwapSite,
} from "./useSwapSites";

export default function ConnectedSites({
  defaultOrigin,
  onDefault,
}: {
  defaultOrigin: string;
  onDefault: (origin: string) => void;
}) {
  const { sites, error: listError } = useSwapSites();
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const opening = useRef(false);
  const privateWindow = extensionApi().extension.inIncognitoContext;
  const error = failure ?? listError;
  const setEnabled = (site: SwapSite, enabled: boolean) => {
    setPending(swapSiteKey(site));
    setFailure(null);
    setWebsiteAccess(site, enabled)
      .catch((reason: unknown) => setFailure(String(reason)))
      .finally(() => setPending(null));
  };
  const intro = "These sites have permission to offer you swaps.";
  if (sites === null)
    return (
      <SettingRow title="Swap sites" help={intro}>
        <Typography
          role={error ? "alert" : "status"}
          color={error ? "error.main" : "text.secondary"}
        >
          {error ?? "Loading swap sites…"}
        </Typography>
      </SettingRow>
    );
  const windowOf = (site: SwapSite) =>
    site.privateWindow ||
    sites.some((other) => other.origin === site.origin && other.privateWindow)
      ? site.privateWindow
        ? "Private windows"
        : "Normal windows"
      : null;
  const columns: DataColumn<SwapSite>[] = [
    {
      key: "allowed",
      title: "Allowed",
      fit: true,
      render: (site) => (
        <Switch
          checked={site.enabled}
          disabled={pending !== null}
          onChange={(_, enabled) => setEnabled(site, enabled)}
          slotProps={{
            input: {
              "aria-label": `Enable ${site.origin}${site.privateWindow ? " in private windows" : ""}`,
            },
          }}
        />
      ),
      narrow: { gridColumn: 1, gridRow: 1 },
    },
    {
      key: "website",
      title: "Website",
      render: (site) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography
            sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
          >
            {site.origin}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {[site.standard ? "Built in" : "Added", windowOf(site)]
              .filter((part) => part !== null)
              .join(" · ")}
          </Typography>
          {site.unreachedTabs > 0 && (
            <Typography
              variant="body2"
              role="status"
              sx={{ color: "warning.tint" }}
            >
              {reloadTabsText(site.unreachedTabs)}
            </Typography>
          )}
        </Box>
      ),
      narrow: { gridColumn: 2, gridRow: 1 },
    },
    {
      key: "default",
      title: "Default",
      fit: true,
      render: (site) => (
        <Box
          component="label"
          sx={{ display: "flex", alignItems: "center", color: "text.secondary" }}
        >
          <Radio
            name="default-site"
            checked={
              site.privateWindow === privateWindow &&
              site.origin === defaultOrigin
            }
            disabled={
              !site.enabled ||
              site.privateWindow !== privateWindow ||
              pending !== null
            }
            onChange={() => onDefault(site.origin)}
            slotProps={{
              input: { "aria-label": `Use ${site.origin} by default` },
            }}
          />
          <Box
            component="span"
            aria-hidden
            sx={{ display: { xs: "inline", sm: "none" } }}
          >
            Default
          </Box>
        </Box>
      ),
      narrow: { gridColumn: 2, gridRow: 2, marginLeft: "-9px" },
    },
    {
      key: "open",
      title: "Open site",
      hideTitle: true,
      fit: true,
      render: (site) => (
        <Tooltip title="Open site">
          <IconButton
            size="small"
            aria-label={`Open ${site.origin}${site.privateWindow ? " in a private window" : ""}`}
            onClick={() => {
              if (opening.current) return;
              opening.current = true;
              setFailure(null);
              openExtensionSite(site.origin, site.privateWindow)
                .catch((reason: unknown) =>
                  setFailure(
                    reason instanceof Error ? reason.message : String(reason),
                  ),
                )
                .finally(() => (opening.current = false));
            }}
          >
            <ArrowOutward fontSize="small" />
          </IconButton>
        </Tooltip>
      ),
      narrow: { gridColumn: 3, gridRow: 1 },
    },
  ];
  return (
    <SettingRow
      title="Swap sites"
      help={intro}
      control={
        <Button
          variant="contained"
          startIcon={<AddOutlined />}
          data-testid="add-swap-site"
          disabled={pending !== null}
          onClick={() => setAdding(true)}
        >
          Add a website from an open tab
        </Button>
      }
    >
      <Box sx={{ display: "grid", gap: 1.5 }}>
        {error && (
          <Typography role="alert" color="error.main">
            {error}
          </Typography>
        )}
        {sites.length === 0 ? (
          <Typography color="text.secondary">
            No swap sites are known yet.
          </Typography>
        ) : (
          <DataTable
            label="Swap sites"
            columns={columns}
            rows={sites}
            rowKey={swapSiteKey}
            rowTestId={() => "swap-site-card"}
            narrowColumns="auto minmax(0, 1fr) auto"
          />
        )}
      </Box>
      {adding && (
        <AddWebsiteDialog
          privateWindow={privateWindow}
          onClose={() => setAdding(false)}
        />
      )}
    </SettingRow>
  );
}
