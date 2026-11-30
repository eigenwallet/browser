import { useEffect, useRef, useState } from "react";
import type { BitcoinNetwork, Command } from "gui-shared/models";
import type { EngineState } from "@/engine-client/useEngine";

type AddressCommand = Extract<
  Command["cmd"],
  "validate_monero_address" | "validate_bitcoin_address"
>;
export type AddressValidation = {
  valid: boolean | null;
  pending: boolean;
  error: string | null;
};

export default function useAddressValidation(
  run: EngineState["run"] | undefined,
  command: AddressCommand,
  input: string,
  network: BitcoinNetwork | undefined,
): AddressValidation {
  const address = input.trim();
  const pending = useRef(Promise.resolve());
  const [result, setResult] = useState<{
    run: EngineState["run"];
    command: AddressCommand;
    address: string;
    network: BitcoinNetwork;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (run === undefined || network === undefined || address === "") return;
    let current = true;
    const finish = (error: string | null) => {
      if (current) setResult({ run, command, address, network, error });
    };
    pending.current = pending.current.then(async () => {
      if (!current) return;
      try {
        await run({ cmd: command, args: { address, network } });
        finish(null);
      } catch (error: unknown) {
        finish(error instanceof Error ? error.message : String(error));
      }
    });
    return () => {
      current = false;
    };
  }, [run, command, address, network]);

  if (run === undefined || network === undefined || address === "")
    return { valid: null, pending: false, error: null };
  if (
    result?.run !== run ||
    result.command !== command ||
    result.address !== address ||
    result.network !== network
  )
    return { valid: null, pending: true, error: null };
  return { valid: result.error === null, pending: false, error: result.error };
}
