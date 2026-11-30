import { useEffect, useState } from "react";

export function useCycle(length: number, ms: number): number {
  const [steps, setSteps] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSteps((value) => value + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return steps % length;
}
