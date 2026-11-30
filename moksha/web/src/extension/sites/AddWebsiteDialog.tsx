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
import { setWebsiteAccess } from "./websiteAccess";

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

export default function AddWebsiteDialog({
  privateWindow,
  onClose,
}: {
  privateWindow: boolean;
  onClose: () => void;
}) {
  const [sites, setSites] = useState<OpenSite[] | null>(null);
  const [chosen, setChosen] = useState<OpenSite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let active = true;
    extensionApi()
      .runtime.sendMessage({ type: "moksha-list-open-tabs" })
      .then(
        (answer) => {
          if (active) setSites(answer as OpenSite[]);
        },
        (failure: unknown) => {
          if (active) setError(String(failure));
        },
      );
    return () => {
      active = false;
    };
  }, []);
  const enable = (site: OpenSite) => {
    setPending(true);
    setError(null);
    setWebsiteAccess({ ...site, privateWindow }, true).then(onClose, (
      failure: unknown,
    ) => {
      setError(String(failure));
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
      <DialogTitle>
        {chosen === null ? "Add a website from an open tab" : "Enable this website?"}
      </DialogTitle>
      {chosen === null ? (
        <DialogContent sx={{ display: "grid", gap: 1.5 }}>
          {error !== null && <Alert severity="error">{error}</Alert>}
          {sites === null && error === null && (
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
            sx={{ ...ORIGIN_SX, p: 1.5, borderRadius: 2, bgcolor: "action.hover" }}
          >
            {chosen.origin}
          </Box>
          <Typography>
            This site can view your balance, addresses and swap history, and
            request swaps.
          </Typography>
          <Typography>
            Check each offer and receiving address in the extension. A
            dishonest site can show false terms or an attacker’s address.
          </Typography>
          <Typography>
            Your recovery phrase and backups stay in the extension.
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
            disabled={pending}
            onClick={() => enable(chosen)}
            sx={{ maxWidth: "100%", overflowWrap: "anywhere", textAlign: "center" }}
          >
            Enable {chosen.origin}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
