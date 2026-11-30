export function parseEngineMessage(data: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch (error: unknown) {
    throw new Error(
      `A message from the engine was not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("A message from the engine was not an object");
  }

  return parsed as Record<string, unknown>;
}
