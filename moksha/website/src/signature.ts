import type * as OpenPGP from "openpgp";

export const FINGERPRINT = "35a844d7f4b55bc44e180ff199b75d3e1476a26e";

export async function verifyRelease(openpgp: typeof OpenPGP, file: Uint8Array, armoredSignature: string, armoredKey: string): Promise<string> {
  const key = await openpgp.readKey({ armoredKey });
  if (key.getFingerprint() !== FINGERPRINT) throw new Error("The downloaded signing key is not the pinned key");
  const result = await openpgp.verify({
    message: await openpgp.createMessage({ binary: file }),
    signature: await openpgp.readSignature({ armoredSignature }),
    verificationKeys: key,
  });
  const [signature, ...others] = result.signatures;
  if (!signature || others.length > 0) throw new Error("Expected one signature");
  await signature.verified;
  return key.getFingerprint();
}
