import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishBuild, rebuildQueue } from "./firefox-dev";

const temporary: string[] = [];
const directory = () => {
  const result = mkdtempSync(path.join(tmpdir(), "moksha-dev-test-"));
  temporary.push(result);
  return result;
};
afterEach(() => temporary.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("Firefox development builds", () => {
  it("coalesces edits without running overlapping builds or losing a Rust rebuild", async () => {
    let finish!: () => void;
    const first = new Promise<void>((resolve) => { finish = resolve; });
    const build = vi.fn().mockImplementationOnce(() => first).mockResolvedValue(undefined);
    const report = vi.fn();
    const queue = rebuildQueue(build, report);
    const running = queue();
    void queue();
    void queue(true);
    void queue();
    expect(build.mock.calls).toEqual([[false]]);
    finish();
    await running;
    expect(build.mock.calls).toEqual([[false], [true]]);
    expect(report).not.toHaveBeenCalled();
  });

  it("retries a failed Rust build before accepting a frontend edit", async () => {
    const failure = new Error("Rust failed");
    const build = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    const report = vi.fn();
    const queue = rebuildQueue(build, report);
    await queue(true);
    expect(report).toHaveBeenCalledWith(failure);
    await queue();
    await queue();
    expect(build.mock.calls).toEqual([[true], [true], [false]]);
  });

  it("keeps the last build on copy failure and replaces old assets on success", () => {
    const root = directory();
    const installed = path.join(root, "extension");
    const first = directory();
    const second = directory();
    writeFileSync(path.join(first, "old.js"), "old");
    writeFileSync(path.join(second, "new.js"), "new");
    publishBuild(first, installed);
    expect(() => publishBuild(path.join(root, "missing"), installed)).toThrow();
    expect(readFileSync(path.join(installed, "old.js"), "utf8")).toBe("old");
    publishBuild(second, installed);
    expect(readFileSync(path.join(installed, "new.js"), "utf8")).toBe("new");
    expect(() => readFileSync(path.join(installed, "old.js"))).toThrow();
  });

  it("reads the source commit in the actual ESM runner, independently of cwd", () => {
    const repo = fileURLToPath(new URL("../..", import.meta.url));
    const module = new URL("./build-commit.ts", import.meta.url).href;
    const env = { ...process.env };
    delete env.VITE_GIT_COMMIT;
    const result = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import { sourceCommit } from ${JSON.stringify(module)}; process.chdir(${JSON.stringify(directory())}); console.log(sourceCommit());`,
    ], { cwd: repo, env, encoding: "utf8" }).trim();
    expect(result).toBe(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim());
  });
});
