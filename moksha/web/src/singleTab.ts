const LOCK_NAME = "eigenwallet/web-taker/single-tab";

export type TabOwnership =
  | { held: true }
  | { held: false };

export async function claimSingleTab(): Promise<TabOwnership> {
  if (!("locks" in navigator)) {
    throw new Error(
      "This browser has no Web Locks API, so a second tab could drive the same " +
        "swap. Use a current Firefox, Chrome or Safari.",
    );
  }

  return new Promise<TabOwnership>((resolveOwnership, rejectOwnership) => {
    navigator.locks
      .request(
        LOCK_NAME,
        { mode: "exclusive", ifAvailable: true },
        (lock) => {
          if (lock === null) {
            resolveOwnership({ held: false });
            return;
          }

          resolveOwnership({ held: true });

          return new Promise<never>(() => {});
        },
      )
      .catch((error: unknown) => {
        rejectOwnership(
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  });
}
