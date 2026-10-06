import { describe, expect, it } from "vitest";
import { parseEngineMessage } from "./engineMessages";

describe("parseEngineMessage", () => {
  it("rejects malformed JSON with a visible protocol reason", () => {
    expect(() => parseEngineMessage("not-json")).toThrow(
      "A message from the engine was not valid JSON",
    );
  });

  it("rejects valid JSON that is not a protocol object", () => {
    expect(() => parseEngineMessage("[]")).toThrow(
      "A message from the engine was not an object",
    );
  });
});
