import { useSyncExternalStore } from "react";

export function secondsUntilDeadline(
  deadlineMs: number,
  nowMs: number,
): number {
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1_000));
}

type Subscribe = (tick: () => void) => () => void;

const subscribers = new Map<number, Subscribe>();

function subscribeEvery(ms: number): Subscribe {
  const known = subscribers.get(ms);
  if (known !== undefined) return known;
  const subscribe: Subscribe = (tick) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  };
  subscribers.set(ms, subscribe);
  return subscribe;
}

interface Clock {
  now: number | null;
  ticks: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  subscribe: Subscribe;
}

const clocks = new Map<number, Clock>();

function clockOf(ms: number): Clock {
  const known = clocks.get(ms);
  if (known !== undefined) return known;
  const clock: Clock = {
    now: null,
    ticks: new Set(),
    timer: null,
    subscribe: (tick) => {
      clock.ticks.add(tick);
      clock.now = Date.now();
      for (const known of clock.ticks) if (known !== tick) known();
      clock.timer ??= setInterval(() => {
        clock.now = Date.now();
        for (const known of clock.ticks) known();
      }, ms);
      return () => {
        clock.ticks.delete(tick);
        if (clock.ticks.size > 0) return;
        clearInterval(clock.timer!);
        clock.timer = null;
        clock.now = null;
      };
    },
  };
  clocks.set(ms, clock);
  return clock;
}

export function useNow(ms: number): number {
  const clock = clockOf(ms);
  const read = () => (clock.now ??= Date.now());
  return useSyncExternalStore(clock.subscribe, read, () =>
    clock.now === null ? Date.now() : clock.now,
  );
}

export function useCountdown(deadlineMs: number): number {
  const read = () => secondsUntilDeadline(deadlineMs, Date.now());
  return useSyncExternalStore(subscribeEvery(250), read, read);
}
