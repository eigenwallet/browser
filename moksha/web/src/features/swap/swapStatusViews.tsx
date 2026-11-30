import { type SwapSetupErrorKind } from "gui-shared/models";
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
import { EngineQueryFailureAlert, ResumableSwapRows } from "@/features/storage-sync/storageSyncViews";
import { EngineState } from "@/engine-client/useEngine";
import { endpointUrls } from "@/shared/lib/endpoints";
import {
  swapTutorialAnchorSelector,
  type SwapTutorialTarget,
} from "@/state/swapTutorial";
import SwapSetupFailureDialog from "@/features/swap-setup/SwapSetupFailureDialog";
import { openExtensionWallet, usesExtension } from "@/engine-client/extensionTransport";
import { Waiting, Empty, EngineButton } from "@/shared/ui/takerCommonViews";
import { selectEngineLifecycle } from "@/state/engineSlice";
import { useNow } from "@/shared/lib/useNow";

export function ResumableSwaps({ engine }: { engine: EngineState }) {
  const entries = useBrowserSelector(selectVisibleResumableSwaps);
  const driversStatus = useBrowserSelector((state) =>
    selectEngineQuery(state, "swapDrivers"),
  );
  const resumableStatus = useBrowserSelector((state) =>
    selectEngineQuery(state, "resumableSwaps"),
  );
  const { moneroNode } = useBrowserSelector(selectEndpoints);
  const now = useNow(1_000);

  if (engine.wallet == null) {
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
      now={now}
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
  onShowSetup,
}: {
  startError?: SwapSetupErrorKind | null;
  onStartErrorClosed?: () => void;
  onShowSetup?: () => void;
}) {
  const dispatch = useAppDispatch();
  const swapError = useBrowserSelector(selectFirstSwapSetupError);
  const terminal = useBrowserSelector((state) =>
    swapError === null
      ? null
      : selectSwapDriver(state, swapError.swapId)?.terminal,
  );
  const shown =
    startError !== null
      ? {
          key: "start",
          error: { kind: startError, details: null },
          close: () => onStartErrorClosed?.(),
        }
      : swapError !== null && terminal != null
        ? {
            key: swapError.swapId,
            error: usesExtension
              ? { ...swapError.error, details: null }
              : swapError.error,
            close: () =>
              dispatch(swapTerminalCardDismissed(swapError.swapId)),
          }
        : null;
  if (shown === null) return null;

  return (
    <SwapSetupFailureDialog
      key={shown.key}
      error={shown.error}
      onDone={shown.close}
      onAction={
        usesExtension
          ? (action) => {
              if (action === "open-extension") return openExtensionWallet();
              onShowSetup?.();
              focusSwapTutorialTarget(action);
            }
          : undefined
      }
    />
  );
}

function focusSwapTutorialTarget(target: SwapTutorialTarget) {
  window.requestAnimationFrame(() => {
    const anchor = document.querySelector<HTMLElement>(
      swapTutorialAnchorSelector(target),
    );
    const control =
      anchor?.matches("input, button") === true
        ? anchor
        : anchor?.querySelector<HTMLElement>("input, button");
    control?.focus();
  });
}
