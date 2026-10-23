import { BitcoinNetwork } from "gui-shared/models";

export interface SiteMaker {
  label: string;
  address: string;
  addresses?: string[];
  quoteUrl?: string;
}

const defaults: Record<BitcoinNetwork, SiteMaker> = {
  [BitcoinNetwork.Mainnet]: {
    label: "MyExchange",
    address:
      "/dns4/p2p.myexchange.cash/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV",
    quoteUrl: "https://p2p.myexchange.cash/quote",
  },
  [BitcoinNetwork.Testnet]: {
    label: "eigenwallet testnet ASB",
    address:
      "/dns4/hermes.eigenwallet.org/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K",
    quoteUrl: "https://hermes.eigenwallet.org/quote",
  },
};

export function deploymentMaker(network: BitcoinNetwork): SiteMaker {
  const configured = import.meta.env.VITE_SITE_MAKER;
  const address = import.meta.env.VITE_MAKER_ADDRESS;
  if (configured !== undefined) {
    const maker = parseSiteMaker(configured);
    if (address !== undefined && address !== maker.address)
      throw new Error("VITE_MAKER_ADDRESS conflicts with VITE_SITE_MAKER");
    return maker;
  }
  const maker = defaults[network];
  if (address === undefined || address === maker.address) return maker;
  return parseSiteMaker(JSON.stringify({ label: "Swap maker", address }));
}

export function parseSiteMaker(json: string): SiteMaker {
  const maker = JSON.parse(json);
  if (maker === null || typeof maker !== "object" || Array.isArray(maker))
    throw new Error("VITE_SITE_MAKER must describe one maker");
  if (
    typeof maker.label !== "string" ||
    !maker.label.trim() ||
    typeof maker.address !== "string" ||
    !/\/p2p\/[^/]+$/.test(maker.address) ||
    (maker.addresses !== undefined &&
      (!Array.isArray(maker.addresses) ||
        maker.addresses.length === 0 ||
        !maker.addresses.every(
          (address: unknown) =>
            typeof address === "string" &&
            /\/p2p\/[^/]+$/.test(address) &&
            address.split("/p2p/").at(-1) ===
              maker.address.split("/p2p/").at(-1),
        )))
  )
    throw new Error("Each site maker needs a label and a peer address");
  if (maker.quoteUrl !== undefined) {
    const url = new URL(maker.quoteUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error("Maker quote URLs must use HTTP(S) without credentials");
  }
  return {
    label: maker.label,
    address: maker.address,
    ...(maker.addresses === undefined ? {} : { addresses: maker.addresses }),
    ...(maker.quoteUrl === undefined ? {} : { quoteUrl: maker.quoteUrl }),
  };
}
