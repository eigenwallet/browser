import { Box, Typography } from "@mui/material";
import { useEffect, type ReactNode } from "react";
import type { ApolloStatus, ApolloSwapStatus } from "gui-shared/models";
import { requestApolloStatus } from "@/engine-client/engine";
import { PiconeroAmount, SatsAmount } from "gui-shared/components";
import { SwapIdentity } from "@/features/swap/SwapCardFrame";
import { selectSwapAmounts } from "@/features/swap/SwapAmountsToolbar";
import SwapDetailsDialog, {
  runningSwapPrivateDetails,
} from "@/features/past-swaps/SwapDetailsDialog";
import { PastSwapDetailsDialog } from "@/features/past-swaps/pastSwapViews";
import { EngineQueryFailureAlert } from "@/features/storage-sync/storageSyncViews";
import { useBrowserSelector } from "@/state/store";
import { selectApolloStatus } from "@/state/walletSyncSlice";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import {
  Section,
  TILE_SX,
  TONE_COLOR,
  Waiting,
  type Tone,
} from "./diagnosticsCommonViews";
import { selectOnChainBackup } from "@/state/browserSettingsSlice";
import {
  selectApprovedAmounts,
  selectApprovedDetails,
} from "@/state/swapsSlice";
import {
  selectResumableSwaps,
  selectPastSwaps,
  selectWalletTransactions,
} from "@/state/historySlice";

const BACKUP_STATE_LABEL: Record<ApolloSwapStatus["state"], string> = {
  Waiting: "Waiting",
  Publishing: "Publishing",
  Published: "Published, not confirmed",
  Confirmed: "Confirmed",
  Abandoned: "Abandoned",
  Retrying: "Retrying",
};

const BACKUP_STATE_TONE: Record<ApolloSwapStatus["state"], Tone> = {
  Waiting: "warning",
  Publishing: "warning",
  Published: "warning",
  Confirmed: "success",
  Abandoned: "error",
  Retrying: "warning",
};

export function backupsStatus(
  status: ApolloStatus | null,
  enabled: boolean,
): { tone: Tone; summary: string } {
  if (status == null) {
    return {
      tone: "disabled",
      summary: enabled ? "Not read yet" : "Off for new swaps",
    };
  }
  const unfinished = status.swaps.filter(
    (swap) => swap.state !== "Confirmed" && swap.state !== "Abandoned",
  );
  const abandoned = status.swaps.filter((swap) => swap.state === "Abandoned");
  if (unfinished.length > 0) {
    return {
      tone: "warning",
      summary: `${unfinished.length} in progress`,
    };
  }
  if (abandoned.length > 0) {
    return { tone: "error", summary: `${abandoned.length} abandoned` };
  }
  if (status.swaps.length === 0) {
    return {
      tone: "disabled",
      summary: enabled ? "None yet" : "Off for new swaps",
    };
  }
  return {
    tone: "success",
    summary: `${status.swaps.length} confirmed`,
  };
}

export function BackupsPane() {
  const status = useBrowserSelector(selectApolloStatus);
  const query = useBrowserSelector((state) =>
    selectEngineQuery(state, "apolloStatus"),
  );
  const enabled = useBrowserSelector(selectOnChainBackup);
  useEffect(() => {
    requestApolloStatus();
  }, []);

  let body: ReactNode;
  if (query.type === "failed") {
    body = (
      <EngineQueryFailureAlert
        status={query}
        title="Could not read the on-chain backups"
        onRetry={requestApolloStatus}
      />
    );
  } else if (status == null) {
    body = <Waiting label="Reading the on-chain backups" />;
  } else if (status.swaps.length === 0) {
    body = (
      <Box sx={TILE_SX} data-testid="backups-pane">
        <Typography variant="body2">
          {enabled
            ? "No swap of this wallet has an on-chain backup yet."
            : "Off. New swaps store no backup on the Bitcoin chain."}
        </Typography>
      </Box>
    );
  } else {
    body = (
      <Box
        data-testid="backups-pane"
        sx={{
          ...TILE_SX,
          p: 0,
          "& > * + *": { borderTop: "1px solid rgba(127, 127, 127, 0.25)" },
        }}
      >
        {status.swaps.map((swap) => (
          <BackupRow key={swap.swap_id} swap={swap} />
        ))}
      </Box>
    );
  }
  return (
    <Section title="On-chain backups">
      <Typography variant="body2" color="text.secondary">
        Each swap that has the backup on stores its encrypted state in one
        Bitcoin transaction. A confirmed backup lets the recovery phrase restore
        the swap.
      </Typography>
      {body}
    </Section>
  );
}

function BackupRow({ swap }: { swap: ApolloSwapStatus }) {
  const resumable = useBrowserSelector(selectResumableSwaps);
  const approvedAmounts = useBrowserSelector(selectApprovedAmounts);
  const approvedDetails = useBrowserSelector((state) =>
    selectApprovedDetails(state, swap.swap_id),
  );
  const stored = useBrowserSelector(
    (state) =>
      selectWalletTransactions(state).find(
        (transaction) => transaction.swap?.swap_id === swap.swap_id,
      )?.swap ?? null,
  );
  const pastRow = useBrowserSelector((state) =>
    selectPastSwaps(state).find(
      (past) =>
        past.type === "Readable" && past.content.swap_id === swap.swap_id,
    ),
  );
  const pastSwap = pastRow?.type === "Readable" ? pastRow.content : undefined;
  const ready = resumable.find(
    (entry) => entry.type === "Ready" && entry.content.swap_id === swap.swap_id,
  );
  const durable = ready?.type === "Ready" ? ready.content : null;
  const amounts =
    selectSwapAmounts(resumable, approvedAmounts, swap.swap_id) ??
    (pastSwap == null
      ? null
      : { btc_amount: pastSwap.btc_amount, xmr_amount: pastSwap.xmr_amount });

  return (
    <Box
      data-testid="backup-row"
      data-backup-state={swap.state}
      data-swap-id={swap.swap_id}
      sx={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 1.5,
        px: 2,
        py: 1.5,
      }}
    >
      <Box
        sx={{
          width: 8,
          height: 8,
          flexShrink: 0,
          borderRadius: "50%",
          bgcolor: TONE_COLOR[BACKUP_STATE_TONE[swap.state]],
        }}
      />
      <SwapIdentity swapId={swap.swap_id} />
      <Typography
        component="span"
        sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
      >
        {amounts == null ? null : (
          <>
            <SatsAmount amount={amounts.btc_amount} /> →{" "}
            <PiconeroAmount amount={amounts.xmr_amount} />
          </>
        )}
      </Typography>
      <Typography color="text.secondary" sx={{ textAlign: "right" }}>
        {BACKUP_STATE_LABEL[swap.state]}
      </Typography>
      {pastSwap != null ? (
        <PastSwapDetailsDialog swap={pastSwap} />
      ) : amounts != null || approvedDetails != null || durable != null ? (
        <SwapDetailsDialog
          swapId={swap.swap_id}
          details={{
            makerAddress: null,
            btcAmount:
              approvedDetails?.btc_lock_amount ?? amounts?.btc_amount ?? null,
            xmrAmount:
              approvedDetails?.xmr_receive_amount ??
              amounts?.xmr_amount ??
              null,
            btcLockFee:
              approvedDetails?.btc_network_fee ?? durable?.btc_lock_fee ?? null,
            cancelTimelock:
              approvedDetails?.cancel_timelock ??
              durable?.cancel_timelock ??
              null,
            punishTimelock:
              approvedDetails?.punish_timelock ??
              durable?.punish_timelock ??
              null,
            ...runningSwapPrivateDetails(approvedDetails ?? null, stored),
          }}
        />
      ) : null}
    </Box>
  );
}
