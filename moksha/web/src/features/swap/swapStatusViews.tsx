import type { SwapSetupErrorView } from "@/protocol/swapSetupErrors";
import { useAppDispatch } from "gui-shared/store";
import { selectEndpoints } from "@/state/browserSettingsSlice";
import {
  selectFirstSwapSetupError,
  swapTerminalCardDismissed,
} from "@/state/swapCardsSlice";
import { selectSwapDriver } from "@/state/swapsSlice";
import {
  refreshResumableSwaps,
  requestAutoResume,
  requestSwapDrivers,
} from "@/engine-client/engine";
import { selectVisibleResumableSwaps } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import { EngineQueryFailureAlert } from "@/shared/ui/EngineQueryFailureAlert";
import { ResumableSwapRows } from "./ResumableSwapRows";
import { EngineState } from "@/engine-client/useEngine";
import { endpointUrls } from "@/shared/lib/endpoints";
import { focusSetupFormTarget } from "@/features/swap-setup/setupFormFocus";
import SwapSetupFailureDialog from "@/features/swap-setup/SwapSetupFailureDialog";
import { Waiting, Empty, EngineButton } from "@/shared/ui/takerCommonViews";
import { selectEngineLifecycle } from "@/state/engineSlice";
import { isWidget } from "@/extension/platform/extensionRole";
import { openWallet } from "@/widgetTransport";

export function ResumableSwaps({ engine }: { engine: EngineState }) {
  const entries = useBrowserSelector(selectVisibleResumableSwaps);
  const driversStatus = useBrowserSelector((state) =>
    selectEngineQuery(state, "swapDrivers"),
  );
  const resumableStatus = useBrowserSelector((state) =>
    selectEngineQuery(state, "resumableSwaps"),
  );
  const { moneroNode } = useBrowserSelector(selectEndpoints);

  if (!engine.walletOpen) {
    return null;
  }

  if (resumableStatus.type === "failed") {
    return (
      <EngineQueryFailureAlert
        status={resumableStatus}
        title="Could not read resumable swaps"
        onRetry={refreshResumableSwaps}
        engineDied={engine.lifecycle.phase === "dead"}
      />
    );
  }

  if (resumableStatus.type === "pending") {
    return <Waiting label="Reading resumable swaps" />;
  }

  if (resumableStatus.type === "idle") {
    return <Empty>resumable swaps have not been read</Empty>;
  }

  if (driversStatus.type === "pending") {
    return <Waiting label="Reading active swap drivers" />;
  }

  if (driversStatus.type === "idle") {
    return <Empty>active swap drivers have not been read</Empty>;
  }

  if (driversStatus.type === "failed") {
    return null;
  }

  return (
    <ResumableSwapRows
      entries={entries}
      renderResume={(swap) => (
        <EngineButton
          engine={engine}
          testId={`swap-resume-${swap.swap_id}`}
          command={() => ({
            cmd: "resume_swap",
            args: {
              swap_id: swap.swap_id,
              monero_nodes: endpointUrls(moneroNode),
            },
          })}
        >
          Resume
        </EngineButton>
      )}
    />
  );
}

export function SwapDriverRegistryFailure() {
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "swapDrivers"),
  );
  const engineDied = useBrowserSelector(
    (state) => selectEngineLifecycle(state).phase === "dead",
  );

  return (
    <EngineQueryFailureAlert
      status={status}
      title="Could not read active swap drivers"
      onRetry={requestSwapDrivers}
      engineDied={engineDied}
    />
  );
}

export function AutoResumeFailure() {
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "autoResume"),
  );
  const engineDied = useBrowserSelector(
    (state) => selectEngineLifecycle(state).phase === "dead",
  );

  return (
    <EngineQueryFailureAlert
      status={status}
      title="Could not auto-resume swaps"
      onRetry={requestAutoResume}
      engineDied={engineDied}
    />
  );
}

export function SwapSetupErrors({
  startError = null,
  onStartErrorClosed,
}: {
  startError?: SwapSetupErrorView | null;
  onStartErrorClosed?: () => void;
}) {
  const dispatch = useAppDispatch();
  const swapError = useBrowserSelector(selectFirstSwapSetupError);
  const driver = useBrowserSelector((state) =>
    swapError === null
      ? null
      : selectSwapDriver(state, swapError.swapId),
  );
  const shown =
    startError !== null
      ? {
          key: "start",
          error: startError,
          close: () => onStartErrorClosed?.(),
        }
      : swapError !== null && driver?.terminal != null
        ? {
            key: swapError.swapId,
            error: swapError.error,
            close: () =>
              dispatch(
                swapTerminalCardDismissed({
                  swapId: swapError.swapId,
                  terminalId: driver.terminalId,
                }),
              ),
          }
        : null;
  if (shown === null) return null;

  return (
    <SwapSetupFailureDialog
      key={shown.key}
      error={shown.error}
      onDone={shown.close}
      onAction={
        isWidget
          ? (action) => {
              if (action === "open-extension") return openWallet();
              focusSetupFormTarget(action);
            }
          : undefined
      }
    />
  );
}
