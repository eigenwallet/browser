import {
  swapFlowCardSx,
  swapFlowActionSx,
  swapFlowActionsSx,
} from "./SwapFlowCard";
import useFocusedApproval, { approvalIsFocused } from "./useFocusedApproval";
import { alpha } from "@mui/material/styles";
import PublicOutlined from "@mui/icons-material/PublicOutlined";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { SatsAmount } from "gui-shared/components";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import {
  subscribeWebsiteControl,
  websiteControlSnapshot,
  type WebsiteControl,
} from "./websiteControl";

export default function WebsiteControlDialog() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const request = useSyncExternalStore(
    subscribeWebsiteControl,
    websiteControlSnapshot,
    websiteControlSnapshot,
  );
  const [failure, setFailure] = useState<{ id: string; error: string } | null>(
    null,
  );
  if (request === null) return null;
  const respond = (allow: boolean) => {
    setFailure(null);
    request.answer(allow).catch((error: unknown) =>
      setFailure({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  };
  return (
    <Box ref={setContainer}>
      {container !== null && (
        <Dialog
          open
          container={container}
          onClose={() => respond(false)}
          disablePortal
          disableScrollLock
          maxWidth={false}
          fullWidth
          sx={{
            position: "relative",
            "& .MuiDialog-container": {
              height: "auto",
              alignItems: "flex-start",
            },
          }}
          slotProps={{
            backdrop: { invisible: true },
            paper: {
              elevation: 3,
              sx: {
                "&.MuiDialog-paper": {
                  ...swapFlowCardSx,
                  my: 0,
                  maxHeight: "none",
                  overflow: "visible",
                },
              },
            },
          }}
        >
          <WebsiteControlReview
            request={request}
            respond={respond}
            error={failure?.id === request.id ? failure.error : null}
          />
        </Dialog>
      )}
    </Box>
  );
}

export function WebsiteControlReview({
  request,
  respond,
  error,
}: {
  request: WebsiteControl;
  respond: (allow: boolean) => void;
  error: string | null;
}) {
  const { command, origin } = request;
  const start = command.cmd === "start_swap";
  const reviewed = useFocusedApproval(request);
  return (
    <>
      <DialogTitle
        component="h2"
        variant="h5"
        sx={{
          fontWeight: 700,
          p: 0,
          fontSize: "1.5rem",
          overflowWrap: "anywhere",
        }}
      >
        {start
          ? "Request an offer from the maker"
          : command.cmd === "cancel_swap"
            ? "Stop this swap's driver?"
            : "Resume this swap?"}
      </DialogTitle>
      <DialogContent
        sx={{
          display: "flex",
          flexDirection: "column",
          gap: 2,
          p: 0,
          flex: "0 0 auto",
          overflow: "visible",
        }}
      >
        <Box
          data-testid="website-control-origin"
          sx={{
            p: 2,
            borderRadius: 3,
            bgcolor: (theme) => alpha(theme.palette.primary.main, 0.1),
            display: "grid",
            gridTemplateColumns: "24px minmax(0, 1fr)",
            columnGap: 1.5,
          }}
        >
          <Box sx={{ pt: 0.25, display: "flex", color: "primary.main" }}>
            <PublicOutlined fontSize="small" />
          </Box>
          <Box>
            <Typography variant="body2" color="text.secondary">
              Initiated on
            </Typography>
            <Typography
              sx={{
                fontFamily: "monospace",
                fontWeight: 700,
                overflowWrap: "anywhere",
              }}
            >
              {origin}
            </Typography>
          </Box>
        </Box>

        {command.cmd === "start_swap" ? (
          <>
            <Box component="dl" sx={{ m: 0 }}>
              <ReceiptRow label="You send">
                <span data-testid="website-control-send">
                  <SatsAmount amount={command.args.btc_sats} />
                </span>
              </ReceiptRow>
            </Box>
            <AddressBlock
              label="Monero receiving address"
              testId="website-control-monero-address"
            >
              {command.args.monero_receive_address}
            </AddressBlock>
            {command.args.bitcoin_refund_address && (
              <AddressBlock
                label="Bitcoin refund address"
                testId="website-control-refund-address"
              >
                {command.args.bitcoin_refund_address}
              </AddressBlock>
            )}
            <AddressBlock
              label="Maker address"
              testId="website-control-maker-address"
            >
              {command.args.maker.map((address) => (
                <div key={address}>{address}</div>
              ))}
            </AddressBlock>
            <Typography variant="body2" color="text.secondary">
              Next, the maker sends its final offer. You confirm that offer
              before any Bitcoin is locked.
            </Typography>
          </>
        ) : (
          <>
            <AddressBlock label="Swap" testId="website-control-swap-id">
              {command.args.swap_id}
            </AddressBlock>
            {command.cmd === "cancel_swap" && (
              <Alert severity="warning">
                This stops the driver. It does not refund or undo the swap.{" "}
                {command.args.disable_auto_resume
                  ? "Automatic resume will also be disabled."
                  : "Automatic resume remains enabled."}
              </Alert>
            )}
          </>
        )}
        {error !== null && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions
        sx={{
          ...swapFlowActionsSx,
          "& .MuiButton-root": { ...swapFlowActionSx, m: 0, flex: 1 },
          "& .MuiButton-root:last-child": { flex: 2 },
        }}
      >
        <Button
          data-testid="website-control-decline"
          variant="outlined"
          color="inherit"
          onClick={() => respond(false)}
        >
          {start ? "Cancel" : "Decline"}
        </Button>
        <Button
          data-testid="website-control-accept"
          variant="contained"
          sx={{
            bgcolor: "primary.main",
            color: "#000",
            "&:hover": { bgcolor: "primary.light" },
          }}
          disabled={!reviewed}
          onClick={() => {
            if (reviewed && approvalIsFocused()) {
              respond(true);
            }
          }}
        >
          {start ? "Get final offer" : "Continue"}
        </Button>
      </DialogActions>
    </>
  );
}

function ReceiptRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: 2,
      }}
    >
      <Typography component="dt" variant="body1" color="text.secondary">
        {label}
      </Typography>
      <Typography
        component="dd"
        variant="body1"
        sx={{
          m: 0,
          textAlign: "right",
          whiteSpace: "nowrap",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {children}
      </Typography>
    </Box>
  );
}

function AddressBlock({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Box
        data-testid={testId}
        sx={{
          mt: 0.5,
          p: 1.5,
          borderRadius: 2,
          bgcolor: "action.hover",
          fontFamily: "monospace",
          fontSize: "0.875rem",
          lineHeight: 1.6,
          overflowWrap: "anywhere",
        }}
      >
        {children}
      </Box>
    </Box>
  );
}
