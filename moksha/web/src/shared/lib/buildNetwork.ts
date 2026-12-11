import { BitcoinNetwork } from "gui-shared/models";

export const BUILD_NETWORK =
  import.meta.env.VITE_NETWORK === "mainnet"
    ? BitcoinNetwork.Mainnet
    : BitcoinNetwork.Testnet;

export const TESTNET = BUILD_NETWORK === BitcoinNetwork.Testnet;
