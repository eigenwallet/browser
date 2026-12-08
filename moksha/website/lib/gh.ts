import { execFileSync } from "node:child_process";

export function gh(args: readonly string[]): void {
  run(args, "inherit");
}

export function ghOutput(args: readonly string[]): Buffer {
  return run(args, "pipe");
}

function run(args: readonly string[], stdout: "inherit" | "pipe"): Buffer {
  try {
    return execFileSync("gh", args, { stdio: ["ignore", stdout, "inherit"], maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new Error("gh is not installed: https://cli.github.com/");
    const status = error instanceof Error && "status" in error ? error.status : undefined;
    const reason = typeof status === "number" ? `with exit code ${status}` : `: ${error instanceof Error ? error.message : String(error)}`;
    throw new Error(`gh ${args.join(" ")} failed ${reason}`);
  }
}
