import { useEffect, useState, type ReactNode } from "react";

export function secondsUntilDeadline(
  deadlineMs: number,
  nowMs: number,
): number {
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1_000));
}

export default function DeadlineCountdown({
  deadlineMs,
  children,
}: {
  deadlineMs: number;
  children: (secondsLeft: number) => ReactNode;
}) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [deadlineMs]);

  return children(secondsUntilDeadline(deadlineMs, now));
}
