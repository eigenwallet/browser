const KEY = "moksha-restarts";
const DELAYS_MS = [3_000, 30_000, 120_000, 600_000];
const FORGET_MS = 30 * 60_000;

export function nextRestartDelay(now = Date.now()): number {
  let count = 0;
  try {
    const last = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (last !== null && now - last.at < FORGET_MS) count = last.count;
  } catch {
  }
  const delay = DELAYS_MS[Math.min(count, DELAYS_MS.length - 1)];
  sessionStorage.setItem(
    KEY,
    JSON.stringify({ count: count + 1, at: now + delay }),
  );
  return delay;
}
