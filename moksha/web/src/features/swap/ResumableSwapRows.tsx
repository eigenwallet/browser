import { Alert, AlertTitle, Box, Typography } from "@mui/material";
import { PiconeroAmount, SatsAmount } from "gui-shared/components";
import {
  type ReadyResumableSwap,
  type ResumableSwap,
  StorageIssueReason,
  StorageKeyClass,
} from "gui-shared/models";
import { swapIdColor } from "gui-shared/utils";
import type { ReactNode } from "react";
import { formatAgo } from "@/shared/lib/formatTime";
import { useNow } from "@/shared/lib/useNow";

export function parseStateTimestamp(timestamp: string): number {
  const match = timestamp.match(
    /^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))? /,
  );

  if (match == null) {
    throw new Error(`Invalid swap state timestamp: ${timestamp}`);
  }

  const [, date, hour, minute, second, fraction = ""] = match;
  const milliseconds = fraction.slice(0, 3).padEnd(3, "0");
  const parsed = Date.parse(
    `${date}T${hour.padStart(2, "0")}:${minute}:${second}.${milliseconds}Z`,
  );

  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid swap state timestamp: ${timestamp}`);
  }

  return parsed;
}

function StateAge({ timestamp }: { timestamp: string }) {
  return formatAgo(parseStateTimestamp(timestamp), useNow(1_000));
}

export function storageKeyClassLabel(keyClass: StorageKeyClass): string {
  switch (keyClass) {
    case StorageKeyClass.DocumentKey:
      return "document key";
    case StorageKeyClass.MakerPeer:
      return "maker peer";
    case StorageKeyClass.MoneroAddress:
      return "Monero address";
    case StorageKeyClass.TransferProof:
      return "transfer proof";
    case StorageKeyClass.AutoResume:
      return "auto-resume preference";
    case StorageKeyClass.ApolloProgress:
      return "on-chain backup progress";
    case StorageKeyClass.StateEntry:
      return "state entry";
    case StorageKeyClass.PeerAddress:
      return "peer address";
  }
}

export function storageIssueReasonLabel(reason: StorageIssueReason): string {
  switch (reason) {
    case StorageIssueReason.MalformedKey:
      return "malformed key";
    case StorageIssueReason.InvalidValue:
      return "invalid stored value";
    case StorageIssueReason.ConcurrentValues:
      return "concurrent values";
    case StorageIssueReason.AmbiguousStamp:
      return "ambiguous write stamp";
    case StorageIssueReason.InvalidState:
      return "invalid swap state";
  }
}

function SwapIdentity({ swapId }: { swapId: string }) {
  return (
    <Box
      sx={{
        alignSelf: "flex-start",
        display: "flex",
        alignItems: "center",
        gap: 0.75,
        maxWidth: "100%",
        py: 0.5,
        pl: 1,
        pr: 1.25,
        borderRadius: 3,
        bgcolor: "action.hover",
      }}
    >
      <Box
        aria-hidden
        sx={{
          width: 10,
          height: 10,
          flexShrink: 0,
          borderRadius: "50%",
          bgcolor: swapIdColor(swapId),
        }}
      />
      <Typography
        variant="caption"
        data-testid={`resumable-swap-id-${swapId}`}
        sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
      >
        {swapId}
      </Typography>
    </Box>
  );
}

const ROW_SX = {
  p: 2,
  display: "flex",
  flexDirection: "column",
  gap: 1.25,
  borderRadius: 4,
  border: 1,
  borderColor: "divider",
} as const;

function ReadyRow({
  swap,
  resumeAction,
}: {
  swap: ReadyResumableSwap;
  resumeAction: ReactNode;
}) {
  return (
    <Box
      data-testid={`resumable-ready-${swap.swap_id}`}
      sx={{
        ...ROW_SX,
        "& a": {
          textDecorationColor: swapIdColor(swap.swap_id),
          textDecorationThickness: "2px",
          textUnderlineOffset: "3px",
        },
      }}
    >
      <SwapIdentity swapId={swap.swap_id} />
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 2,
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1,
            fontWeight: 500,
          }}
        >
          <SatsAmount amount={swap.btc_amount} />
          <span>→</span>
          <PiconeroAmount amount={swap.xmr_amount} />
        </Box>
        {resumeAction}
      </Box>
      <Typography variant="caption" color="text.secondary">
        {swap.state_name} · <StateAge timestamp={swap.updated_at} />
      </Typography>
      {swap.warnings.length > 0 && (
        <Alert
          severity="warning"
          data-testid={`resumable-warnings-${swap.swap_id}`}
        >
          <AlertTitle>Replicated storage warning</AlertTitle>
          {swap.warnings.map((warning) => (
            <Typography
              component="div"
              variant="body2"
              key={`${warning.key_class}-${warning.reason}`}
            >
              {storageKeyClassLabel(warning.key_class)}:{" "}
              {storageIssueReasonLabel(warning.reason)}
            </Typography>
          ))}
        </Alert>
      )}
    </Box>
  );
}

function BlockedRow({
  entry,
  index,
}: {
  entry: Extract<ResumableSwap, { type: "Blocked" }>["content"];
  index: number;
}) {
  const identity = entry.swap_id;

  return (
    <Box data-testid={`resumable-blocked-${identity ?? index}`} sx={ROW_SX}>
      {identity == null ? (
        <Typography variant="caption" color="text.secondary">
          Swap identity unavailable
        </Typography>
      ) : (
        <SwapIdentity swapId={identity} />
      )}
      <Alert severity="error">
        <AlertTitle>Swap cannot be resumed</AlertTitle>
        {storageKeyClassLabel(entry.key_class)}:{" "}
        {storageIssueReasonLabel(entry.reason)}
      </Alert>
    </Box>
  );
}

export function ResumableSwapRows({
  entries,
  renderResume,
}: {
  entries: ResumableSwap[];
  renderResume: (swap: ReadyResumableSwap) => ReactNode;
}) {
  return (
    <Box
      data-testid="resumable-swaps"
      sx={{ display: "flex", flexDirection: "column", gap: 2 }}
    >
      {entries.map((entry, index) => {
        if (entry.type === "Blocked") {
          return (
            <BlockedRow
              entry={entry.content}
              index={index}
              key={`blocked-${entry.content.swap_id ?? "document"}-${entry.content.key_class}-${entry.content.reason}`}
            />
          );
        }

        return (
          <ReadyRow
            swap={entry.content}
            resumeAction={renderResume(entry.content)}
            key={`ready-${entry.content.swap_id}`}
          />
        );
      })}
    </Box>
  );
}
