import { useState, useEffect } from "react";
import { appStore } from "#store/appStore.ts";
import { useActiveSwapInfo } from "#store/hooks.ts";
import { logsToRawString } from "#utils/parseUtils.ts";
import { host } from "#host/host.ts";
import { parseCliLogString } from "#models/cliModel.ts";
import logger from "#utils/logger.ts";
import { submitFeedbackViaHttp } from "#renderer/api.ts";
import { addFeedbackId } from "#store/features/conversationsSlice.ts";
import { AttachmentInput } from "#models/apiModel.ts";
import { useSnackbar } from "notistack";
import { HashedLog, hashLogs } from "#store/features/logsSlice.ts";

export const MAX_FEEDBACK_LENGTH = 4000;

interface FeedbackInputState {
  bodyText: string;
  selectedSwap: string | null;
  attachDaemonLogs: boolean;
  isSwapLogsRedacted: boolean;
  isDaemonLogsRedacted: boolean;
}

interface FeedbackLogsState {
  swapLogs: HashedLog[];
  daemonLogs: HashedLog[];
}

const initialInputState: FeedbackInputState = {
  bodyText: "",
  selectedSwap: null,
  attachDaemonLogs: true,
  isSwapLogsRedacted: false,
  isDaemonLogsRedacted: false,
};

const initialLogsState: FeedbackLogsState = {
  swapLogs: [],
  daemonLogs: [],
};

export function useFeedback() {
  const currentSwapId = useActiveSwapInfo();
  const { enqueueSnackbar } = useSnackbar();

  const [inputState, setInputState] = useState<FeedbackInputState>({
    ...initialInputState,
    selectedSwap: currentSwapId?.swap_id || null,
  });
  const [logsState, setLogsState] =
    useState<FeedbackLogsState>(initialLogsState);
  const [error, setError] = useState<string | null>(null);

  // Fetch swap logs when selection changes
  useEffect(() => {
    if (inputState.selectedSwap === null) {
      setLogsState((prev) => ({ ...prev, swapLogs: [] }));
      return;
    }

    host().swap.getLogsOfSwap(inputState.selectedSwap, inputState.isSwapLogsRedacted)
      .then((response) => {
        const parsedLogs = response.logs.map(parseCliLogString);
        setLogsState((prev) => ({
          ...prev,
          swapLogs: hashLogs(parsedLogs),
        }));
        setError(null);
      })
      .catch((e) => {
        logger.error(`Failed to fetch swap logs: ${e}`);
        setLogsState((prev) => ({ ...prev, swapLogs: [] }));
        setError(`Failed to fetch swap logs: ${e}`);
      });
  }, [inputState.selectedSwap, inputState.isSwapLogsRedacted]);

  // Fetch/process daemon logs when settings change
  useEffect(() => {
    if (!inputState.attachDaemonLogs) {
      setLogsState((prev) => ({ ...prev, daemonLogs: [] }));
      return;
    }

    const logs = appStore().getState().logs;
    if (logs == null) {
      setError("Failed to attach daemon logs: the log store is unavailable");
      return;
    }
    const hashedLogs = logs.state.logs;

    if (inputState.isDaemonLogsRedacted) {
      const logs = hashedLogs.map((h) => h.log);
      host().swap.redactLogs(logs)
        .then((redactedLogs) => {
          setLogsState((prev) => ({
            ...prev,
            daemonLogs: hashLogs(redactedLogs),
          }));
          setError(null);
        })
        .catch((e) => {
          logger.error(`Failed to redact daemon logs: ${e}`);
          setLogsState((prev) => ({ ...prev, daemonLogs: [] }));
          setError(`Failed to redact daemon logs: ${e}`);
        });
    } else {
      setLogsState((prev) => ({ ...prev, daemonLogs: hashedLogs }));
    }
  }, [inputState.attachDaemonLogs, inputState.isDaemonLogsRedacted]);

  const clearState = () => {
    setInputState(initialInputState);
    setLogsState(initialLogsState);
    setError(null);
  };

  const submitFeedback = async () => {
    try {

      if (inputState.bodyText.length === 0) {
        throw new Error("User did not enter a message");
      }

      const attachments: AttachmentInput[] = [];
      // Add swap logs as an attachment
      if (logsState.swapLogs.length > 0) {
        attachments.push({
          key: `swap_logs_${inputState.selectedSwap}.txt`,
          content: logsToRawString(logsState.swapLogs.map((h) => h.log)),
        });
      }

      // Handle daemon logs
      if (logsState.daemonLogs.length > 0) {
        attachments.push({
          key: "daemon_logs.txt",
          content: logsToRawString(logsState.daemonLogs.map((h) => h.log)),
        });
      }

      // Call the updated API function
      const feedbackId = await submitFeedbackViaHttp(
        inputState.bodyText,
        attachments,
      );

      enqueueSnackbar("Feedback submitted successfully", {
        variant: "success",
      });

      // Dispatch only the ID
      appStore().dispatch(addFeedbackId(feedbackId));
    } catch (error: unknown) {
      const failure =
        error instanceof Error ? error : new Error(String(error));
      setError(failure.message);
      throw failure;
    }
  };

  return {
    input: inputState,
    setInputState,
    logs: logsState,
    error,
    clearState,
    submitFeedback,
  };
}
