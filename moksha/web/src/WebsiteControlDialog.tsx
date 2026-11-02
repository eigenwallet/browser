import { SWAP_BOX_HEIGHT, SWAP_FLOW_MAX_WIDTH } from "./SwapFlowCard";
import useFocusedApproval, { approvalIsFocused } from "./useFocusedApproval";
import { Alert, Box, Button, Dialog, Typography } from "@mui/material";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { selectSwapStopsBeforeLock } from "./browserSwapsSlice";
import { PROMPT_WINDOW } from "./promptWindow";
import { useBrowserSelector } from "./store";
import SwapStepFrame from "./SwapStepFrame";
import {
  subscribeWebsiteControl,
  websiteControlSnapshot,
  type WebsiteControl,
} from "./websiteControl";
import WebsiteOrigin from "./WebsiteOrigin";

const PROMPT_PAPER_SX = {
  m: 0,
  width: "100%",
  maxWidth: "none",
  height: "100%",
  maxHeight: "none",
  borderRadius: 0,
  overflow: "hidden",
} as const;

const PAGE_PAPER_SX = {
  m: 0,
  mx: "auto",
  width: "100%",
  maxWidth: SWAP_FLOW_MAX_WIDTH,
  height: SWAP_BOX_HEIGHT,
  maxHeight: "none",
  border: 1,
  borderColor: "divider",
  borderRadius: 3,
  overflow: "hidden",
} as const;

function reviewTitle(
  command: WebsiteControl["command"],
  stopsBeforeLock: boolean,
) {
  if (command.cmd === "resume_swap") return "Resume this swap?";
  return stopsBeforeLock ? "Cancel this swap?" : "Stop this swap's driver?";
}

export default function WebsiteControlDialog() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const request = useSyncExternalStore(
    subscribeWebsiteControl,
    websiteControlSnapshot,
    websiteControlSnapshot,
  );
  const stopsBeforeLock = useBrowserSelector(
    (root) =>
      request?.command.cmd === "cancel_swap" &&
      selectSwapStopsBeforeLock(
        root.browserSwaps,
        request.command.args.swap_id,
      ),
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
          aria-label={reviewTitle(request.command, stopsBeforeLock)}
          sx={
            PROMPT_WINDOW
              ? undefined
              : {
                  position: "relative",
                  "& .MuiDialog-container": {
                    height: "auto",
                    alignItems: "flex-start",
                  },
                }
          }
          slotProps={{
            backdrop: { invisible: true },
            paper: {
              elevation: 3,
              sx: {
                "&.MuiDialog-paper": PROMPT_WINDOW
                  ? PROMPT_PAPER_SX
                  : PAGE_PAPER_SX,
              },
            },
          }}
        >
          <WebsiteControlReview
            request={request}
            respond={respond}
            stopsBeforeLock={stopsBeforeLock}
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
  stopsBeforeLock = false,
  error,
}: {
  request: WebsiteControl;
  respond: (allow: boolean) => void;
  stopsBeforeLock?: boolean;
  error: string | null;
}) {
  const { command, origin } = request;
  const reviewed = useFocusedApproval(request);
  return (
    <SwapStepFrame
      embedded
      step={3}
      title={reviewTitle(command, stopsBeforeLock)}
      footer={
        <>
          <Button
            data-testid="website-control-decline"
            variant="outlined"
            color="inherit"
            onClick={() => respond(false)}
          >
            {stopsBeforeLock ? "Keep swap" : "Decline"}
          </Button>
          <Button
            data-testid="website-control-accept"
            variant="contained"
            disabled={!reviewed}
            onClick={() => {
              if (reviewed && approvalIsFocused()) {
                respond(true);
              }
            }}
          >
            {stopsBeforeLock ? "Cancel swap" : "Continue"}
          </Button>
        </>
      }
    >
      <WebsiteOrigin origin={origin} testId="website-control-origin" />
      <AddressBlock label="Swap" testId="website-control-swap-id">
        {command.args.swap_id}
      </AddressBlock>
      {stopsBeforeLock ? (
        <Alert severity="info">No Bitcoin was locked.</Alert>
      ) : (
        command.cmd === "cancel_swap" && (
          <Alert severity="warning">
            This stops the driver. It does not refund or undo the swap.{" "}
            {command.args.disable_auto_resume
              ? "Automatic resume will also be disabled."
              : "Automatic resume remains enabled."}
          </Alert>
        )
      )}
      {error !== null && <Alert severity="error">{error}</Alert>}
    </SwapStepFrame>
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
