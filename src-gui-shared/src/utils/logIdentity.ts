import type { CliLog } from "../models/cliModel";

export function serializeCliLog(log: CliLog | string): string {
  if (typeof log === "string") {
    return JSON.stringify({ type: "string", value: log });
  }

  return JSON.stringify({
    type: "object",
    timestamp: log.timestamp,
    level: log.level,
    target:
      log.target == null
        ? { type: "absent" }
        : { type: "present", value: log.target },
    fields: log.fields,
    spans:
      log.spans == null
        ? { type: "absent" }
        : { type: "present", value: log.spans },
  });
}
