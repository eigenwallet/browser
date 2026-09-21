import type { TauriBitcoinSyncProgress } from "../models/tauriModel";

export function conservativeBitcoinSyncProgress(
  readings: TauriBitcoinSyncProgress[],
): TauriBitcoinSyncProgress {
  const known = readings.filter(
    (
      progress,
    ): progress is Extract<TauriBitcoinSyncProgress, { type: "Known" }> =>
      progress.type === "Known",
  );
  if (known.length === 0) {
    return { type: "Unknown" };
  }

  const consumed = known.reduce(
    (total, entry) => total + entry.content.consumed,
    0,
  );
  const total = known.reduce(
    (combined, entry) => combined + entry.content.total,
    0,
  );
  if (consumed === 0 || total === 0) {
    return { type: "Unknown" };
  }

  return { type: "Known", content: { consumed, total } };
}
