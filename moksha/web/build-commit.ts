import { execFileSync } from "node:child_process";
import path from "node:path";

export function sourceCommit(): string {
  const commit =
    process.env.VITE_GIT_COMMIT === undefined
      ? execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: path.resolve(__dirname, "../.."),
          encoding: "utf8",
        }).trim()
      : process.env.VITE_GIT_COMMIT;
  if (!/^[0-9a-f]{40}$/.test(commit))
    throw new Error("The build requires a full source Git commit hash");
  return commit;
}
