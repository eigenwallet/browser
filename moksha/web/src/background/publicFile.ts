const READ_TIMEOUT_MS = 30 * 1000;

export async function readJsonFile(url: string, name: string): Promise<unknown> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`The ${name} answered with status ${response.status}`);
  return (await response.json()) as unknown;
}
