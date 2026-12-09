import { useEffect, useRef, useState } from "react";

export const SYNC_FAILURE_NOTICE_MS = 5_000;

const SHORT_ERROR_LENGTH = 90;

export function shortSyncError(error: string): string {
  const line = error.split("\n")[0].trim();
  if (line.length <= SHORT_ERROR_LENGTH) return line;
  const cut = line.slice(0, SHORT_ERROR_LENGTH);
  const space = cut.lastIndexOf(" ");
  let kept = space > SHORT_ERROR_LENGTH / 2 ? cut.slice(0, space) : cut;
  const open = kept.lastIndexOf("(");
  if (open !== -1 && !kept.slice(open).includes(")"))
    kept = kept.slice(0, open);
  return `${kept.trimEnd()}…`;
}

export interface SyncFailureNotice {
  error: string;
  round: number;
}

export function useSyncFailureNotice({
  failure,
  syncing,
}: {
  failure: string | null;
  syncing: boolean;
}): SyncFailureNotice | null {
  const [notice, setNotice] = useState<SyncFailureNotice | null>(null);
  const shownRef = useRef<string | null>(null);
  const roundRef = useRef(0);

  useEffect(() => {
    if (failure != null) {
      if (failure === shownRef.current) return;
      shownRef.current = failure;
      roundRef.current += 1;
      setNotice({ error: failure, round: roundRef.current });
      return;
    }
    shownRef.current = null;
    if (!syncing) setNotice(null);
  }, [failure, syncing]);

  useEffect(() => {
    if (notice == null) return;
    const timer = setTimeout(() => setNotice(null), SYNC_FAILURE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  return notice;
}
