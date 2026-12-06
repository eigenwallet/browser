import type { LogScrollback } from "gui-shared/host";
import { parseCliLogString } from "gui-shared/models";
import { hashLogs, type HashedLog } from "gui-shared/store";
import { RETAINED_LINES, type LogUpdate } from "./logArchive";

export type LogObserver = (listener: (update: LogUpdate) => void) => () => void;

export function observeScrollback(
  listener: (scrollback: LogScrollback) => void,
  observe: LogObserver,
): () => void {
  let logs: HashedLog[] | null = null;

  return observe((update) => {
    if ("failure" in update) {
      listener({ logs, failure: update.failure });
      return;
    }

    logs =
      "retained" in update
        ? parse(update.retained)
        : (logs ?? []).concat(parse(update.appended)).slice(-RETAINED_LINES);

    listener({ logs, failure: null });
  });
}

function parse(lines: string[]): HashedLog[] {
  return hashLogs(lines.map(parseCliLogString));
}
