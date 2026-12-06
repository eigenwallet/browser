const relativeTime = new Intl.RelativeTimeFormat(undefined, {
  numeric: "always",
});

const finishedDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatAgo(atMs: number, now: number): string {
  const seconds = (now - Math.min(atMs, now)) / 1_000;

  if (Math.round(seconds) === 0) {
    return "just now";
  }
  if (seconds < 60) {
    return relativeTime.format(-Math.round(seconds), "second");
  }
  if (seconds < 60 * 60) {
    return relativeTime.format(-Math.round(seconds / 60), "minute");
  }
  if (seconds < 24 * 60 * 60) {
    return relativeTime.format(-Math.round(seconds / (60 * 60)), "hour");
  }
  if (seconds < 30 * 24 * 60 * 60) {
    return relativeTime.format(-Math.round(seconds / (24 * 60 * 60)), "day");
  }
  if (seconds < 365 * 24 * 60 * 60) {
    return relativeTime.format(
      -Math.round(seconds / (30 * 24 * 60 * 60)),
      "month",
    );
  }

  return relativeTime.format(
    -Math.round(seconds / (365 * 24 * 60 * 60)),
    "year",
  );
}

export function formatFinishedAt(micros: number): string {
  const date = new Date(micros / 1_000);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid finished swap timestamp: ${micros}`);
  }
  return finishedDate.format(date);
}
