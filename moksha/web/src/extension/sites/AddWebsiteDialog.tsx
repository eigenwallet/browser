import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { extensionApi } from "@/shared/lib/extensionApi";
import { focusOnMount } from "@/shared/lib/focusOnMount";
import { watchSiteChanges } from "./useSwapSites";
import { setWebsiteAccess, WebsiteAccessDenied } from "./websiteAccess";

interface OpenSite {
  origin: string;
  title: string;
  tabs: number;
  enabled: boolean;
  standard: boolean;
}

const ORIGIN_SX = {
  fontFamily: "monospace",
  fontWeight: 500,
  overflowWrap: "anywhere",
} as const;

function tabCaption({ title, tabs }: OpenSite) {
  const more = tabs - 1;
  return [
    title === "" ? null : `Tab: ${title}`,
    more === 0 ? null : `and ${more} more ${more === 1 ? "tab" : "tabs"}`,
  ]
    .filter((part) => part !== null)
    .join(" ");
}

export default function AddWebsiteDialog({ onClose }: { onClose: () => void }) {
  const [sites, setSites] = useState<OpenSite[] | null>(null);
  const [chosen, setChosen] = useState<OpenSite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  useEffect(() => {
    if (pending) return;
    const { runtime, tabs } = extensionApi();
    let active = true;
    let reading = false;
    let again = false;
    let stale = false;
    const read = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      do {
        again = false;
        stale = false;
        try {
          const answer = await runtime.sendMessage({
            type: "moksha-list-open-tabs",
          });
          if (!active || stale) continue;
          if (!Array.isArray(answer))
            throw new Error("Could not load open tabs.");
          const next: OpenSite[] = answer;
          setSites(next);
          setListError(null);
          setChosen((choice) =>
            next.find(
              (site) => site.origin === choice?.origin && !site.enabled,
            ) ?? null,
          );
        } catch (failure) {
          if (!active || stale) continue;
          setSites(null);
          setChosen(null);
          setListError(String(failure));
        }
        setChecking(false);
      } while (active && again);
      reading = false;
    };
    const refresh = () => {
      stale = true;
      setChecking(true);
      void read();
    };
    const origins = new Map<number, string | null>();
    const updated = (id: number, change: { url?: string; title?: string }) => {
      if (change.url !== undefined) {
        const url = URL.canParse(change.url) ? new URL(change.url) : null;
        const origin =
          url !== null && ["http:", "https:"].includes(url.protocol)
            ? url.origin
            : null;
        const moved = origins.get(id) !== origin;
        origins.set(id, origin);
        if (moved) return refresh();
      }
      if (change.url !== undefined || change.title !== undefined) void read();
    };
    const stopWatching = watchSiteChanges(refresh);
    tabs.onCreated.addListener(refresh);
    tabs.onUpdated.addListener(updated);
    tabs.onRemoved.addListener(refresh);
    void read();
    return () => {
      active = false;
      stopWatching();
      tabs.onCreated.removeListener(refresh);
      tabs.onUpdated.removeListener(updated);
      tabs.onRemoved.removeListener(refresh);
    };
  }, [pending]);
  const enable = (site: OpenSite) => {
    setPending(true);
    setError(null);
    setWebsiteAccess(site, true).then(onClose, (failure: unknown) => {
      setError(String(failure));
      setDenied(failure instanceof WebsiteAccessDenied);
      setPending(false);
    });
  };
  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={pending ? undefined : onClose}
      data-testid="add-website-dialog"
    >
      <DialogTitle
        key={chosen === null ? "list" : "confirm"}
        tabIndex={-1}
        ref={focusOnMount}
        sx={{ outline: "none" }}
      >
        {chosen === null
          ? "Add a website from an open tab"
          : "Enable this website?"}
      </DialogTitle>
      {chosen === null ? (
        <DialogContent sx={{ display: "grid", gap: 1.5 }}>
          {listError !== null && <Alert severity="error">{listError}</Alert>}
          {error !== null && !denied && (
            <Alert severity="error">{error}</Alert>
          )}
          {sites === null && listError === null && (
            <Typography color="text.secondary">Reading open tabs…</Typography>
          )}
          {sites?.length === 0 && (
            <Typography color="text.secondary">
              No website is open in this window kind.
            </Typography>
          )}
          <List disablePadding>
            {sites?.map((site) => (
              <ListItemButton
                key={site.origin}
                data-testid="open-tab-site"
                disabled={site.enabled}
                onClick={() => {
                  setError(null);
                  setChosen(site);
                }}
                sx={{
                  borderRadius: 3,
                  display: "grid",
                  gap: 0.25,
                  justifyItems: "start",
                }}
              >
                <Typography sx={ORIGIN_SX}>{site.origin}</Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ overflowWrap: "anywhere" }}
                >
                  {site.enabled ? "Already enabled" : tabCaption(site)}
                </Typography>
              </ListItemButton>
            ))}
          </List>
        </DialogContent>
      ) : (
        <DialogContent sx={{ display: "grid", gap: 1.5 }}>
          <Box
            data-testid="add-website-origin"
            sx={{
              ...ORIGIN_SX,
              p: 1.5,
              borderRadius: 2,
              bgcolor: "action.hover",
            }}
          >
            {chosen.origin}
          </Box>
          <Typography>
            The extension shows its swap form on this site until you close the
            browser. The site chooses the maker of its swaps.
          </Typography>
          <Typography>
            The site cannot read your wallet. You confirm each swap in the
            extension’s own window.
          </Typography>
          {error !== null && <Alert severity="error">{error}</Alert>}
        </DialogContent>
      )}
      <DialogActions sx={{ flexWrap: "wrap" }}>
        <Button
          color="inherit"
          disabled={pending}
          onClick={() => {
            if (chosen === null) onClose();
            else {
              setError(null);
              setChosen(null);
            }
          }}
        >
          Cancel
        </Button>
        {chosen !== null && (
          <Button
            variant="contained"
            data-testid="add-website-enable"
            disabled={pending || checking}
            onClick={() => enable(chosen)}
            sx={{
              maxWidth: "100%",
              overflowWrap: "anywhere",
              textAlign: "center",
            }}
          >
            Enable {chosen.origin}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
