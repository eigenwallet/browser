import { promptContentSx, swapFlowDialogPaperSx } from "@/shared/ui/SwapFlowCard";
import useFocusedApproval, { approvalIsFocused } from "@/shared/lib/useFocusedApproval";
import { Alert, Box, Button, Dialog, Typography } from "@mui/material";
import { useState, type ReactNode } from "react";
import { selectSwapStopsBeforeLock } from "@/state/swapsSlice";
import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import { useBrowserSelector } from "@/state/store";
import SwapStepFrame from "@/features/swap/SwapStepFrame";
import type { WebsiteControlRequest } from "@/protocol/websiteRequests";
import { selectWebsiteReview } from "@/state/websitesSlice";
import { answerWebsiteControl } from "@/engine-client/engine";
import WebsiteOrigin from "./WebsiteOrigin";

function reviewTitle(
  command: WebsiteControlRequest["command"],
  stopsBeforeLock: boolean,
) {
  if (command.cmd === "resume_swap") return "Resume this swap?";
  return stopsBeforeLock ? "Cancel this swap?" : "Stop this swap's driver?";
}

export default function WebsiteControlDialog() {
  const request = useBrowserSelector(selectWebsiteReview);
  const stopsBeforeLock = useBrowserSelector(
    (root) =>
      request?.command.cmd === "cancel_swap" &&
      selectSwapStopsBeforeLock(root, request.command.args.swap_id),
  );
  const [failure, setFailure] = useState<{ id: string; error: string } | null>(
    null,
  );
  if (request === null) return null;
  const respond = (allow: boolean) => {
    setFailure(null);
    answerWebsiteControl(request.id, allow).catch((error: unknown) =>
      setFailure({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  };
  return (
    <Dialog
      open
      onClose={() => respond(false)}
      maxWidth={false}
      fullWidth
      fullScreen={PROMPT_WINDOW}
      aria-label={reviewTitle(request.command, stopsBeforeLock)}
      slotProps={{
        paper: {
          elevation: 3,
          sx: PROMPT_WINDOW ? promptContentSx : swapFlowDialogPaperSx,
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
  );
}

export function WebsiteControlReview({
  request,
  respond,
  stopsBeforeLock = false,
  error,
}: {
  request: WebsiteControlRequest;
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
