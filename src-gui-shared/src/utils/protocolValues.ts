export type OfferExpiration =
  | { type: "valid"; seconds: number }
  | { type: "invalid"; error: string };

export function parseOfferExpiration(value: unknown): OfferExpiration {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return {
      type: "invalid",
      error: "The backend did not provide a usable approval deadline.",
    };
  }

  return { type: "valid", seconds: value };
}

export function refundShares(lockSats: number, amnestySats: number) {
  const refundHundredths = Number(
    (BigInt(lockSats - amnestySats) * 10_000n) / BigInt(lockSats),
  );
  return {
    refund: refundHundredths / 100,
    deposit: (10_000 - refundHundredths) / 100,
  };
}
