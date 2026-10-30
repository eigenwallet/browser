import { describe, expect, it } from "vitest";
import { walletName } from "./walletNames";

describe("walletName", () => {
  it("names a wallet by its id", () => {
    expect(walletName("3f9a1c2e5b7d9f01")).toBe(walletName("3f9a1c2e5b7d9f01"));
    expect(walletName("3f9a1c2e5b7d9f01")).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(walletName("3f9a1c2e5b7d9f01")).not.toBe(
      walletName("b71e04d9a0c3e5f7"),
    );
  });

  it("rejects an id that is not hex", () => {
    expect(() => walletName("wallet-1")).toThrow("8 hex characters");
  });

  it("names a wallet by the engine's 16-character seed fingerprint", () => {
    const fingerprint = "9f86d081884c7d65";
    expect(walletName(fingerprint)).toBe(walletName(fingerprint.slice(0, 8)));
  });
});
