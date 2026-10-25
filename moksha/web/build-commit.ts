export function sourceCommit(): string {
  const commit = process.env.VITE_GIT_COMMIT;
  if (!commit || !/^[0-9a-f]{40}$/.test(commit))
    throw new Error("VITE_GIT_COMMIT must be the full source Git commit hash");
  return commit;
}
