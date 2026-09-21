import { useEffect, useState } from "react";
import { host } from "#host/host.ts";

let cached: string | undefined;
let pending: Promise<string | undefined> | undefined;

export function useGuiVersion(): string | undefined {
  const [version, setVersion] = useState<string | undefined>(cached);

  useEffect(() => {
    if (cached !== undefined) return;
    pending ??= host()
      .getVersion()
      .catch((err) => {
        console.warn("Failed to read the app version from the host", err);
        return undefined;
      });
    let cancelled = false;
    pending.then((v) => {
      if (v === undefined) return;
      cached = v;
      if (!cancelled) setVersion(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return version;
}
