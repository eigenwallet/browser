import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function sourceCommit(): string {
  const commit =
    process.env.VITE_GIT_COMMIT === undefined
      ? execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: fileURLToPath(new URL("../..", import.meta.url)),
          encoding: "utf8",
        }).trim()
      : process.env.VITE_GIT_COMMIT;
  if (!/^[0-9a-f]{40}$/.test(commit))
    throw new Error("The build requires a full source Git commit hash");
  return commit;
}
