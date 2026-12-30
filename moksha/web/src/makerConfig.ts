export interface SiteMaker {
  label: string;
  address: string;
  addresses?: string[];
  quoteUrl?: string;
}

export type MakerNetwork = "mainnet" | "testnet";

const defaults: Record<MakerNetwork, SiteMaker> = {
  mainnet: {
    label: "MyExchange",
    address:
      "/dns4/p2p.myexchange.cash/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV",
    quoteUrl: "https://p2p.myexchange.cash/quote",
  },
  testnet: {
    label: "eigenwallet testnet ASB",
    address:
      "/dns4/hermes.eigenwallet.org/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K",
    quoteUrl: "https://hermes.eigenwallet.org/quote",
  },
};

export function configuredMaker(
  network: MakerNetwork,
  siteMaker: string | undefined,
  makerAddress: string | undefined,
): SiteMaker {
  if (siteMaker !== undefined) {
    const maker = parseSiteMaker(siteMaker);
    if (makerAddress !== undefined && makerAddress !== maker.address)
      throw new Error("VITE_MAKER_ADDRESS conflicts with VITE_SITE_MAKER");
    return maker;
  }
  const maker = defaults[network];
  if (makerAddress === undefined || makerAddress === maker.address)
    return maker;
  return parseSiteMaker(
    JSON.stringify({ label: "Swap maker", address: makerAddress }),
  );
}

const peerId = (address: string) => address.split("/p2p/").at(-1);

export function storedSwapMakerAddress(
  buildAddress: string,
  swapPeerId: string | undefined,
): string | null {
  if (swapPeerId === undefined) return null;
  return peerId(buildAddress) === swapPeerId
    ? buildAddress
    : `/p2p/${swapPeerId}`;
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
            peerId(address) === peerId(maker.address),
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

export const WIDGET_MAKER_MAX_BYTES = 4_096;
export const WIDGET_MAKER_MAX_ROUTES = 4;
const WIDGET_MAKER_MAX_LABEL = 64;
const INVISIBLE_LABEL_CHARACTER =
  /(?!\u200C|\u200D)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const FLAG_TAG_SEQUENCE =
  /\u{1F3F4}[\u{E0061}-\u{E007A}]{2}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,4}\u{E007F}/gu;
const RELEASE_ROUTE =
  /^\/dns[46]\/([a-z0-9.-]+)\/tcp\/443\/(?:wss|tls\/ws|x-parity-wss\/[^/]+)\/p2p\/[1-9A-HJ-NP-Za-km-z]+$/;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function isReleaseRoute(route: string): boolean {
  const match = RELEASE_ROUTE.exec(route);
  if (match === null) return false;
  const host = match[1];
  return (
    host.includes(".") && host !== "localhost" && !host.endsWith(".localhost")
  );
}

export function parseWidgetMaker(
  json: unknown,
  development: boolean,
): SiteMaker {
  if (typeof json !== "string")
    throw new Error("The swap tag has no maker attribute");
  if (new TextEncoder().encode(json).length > WIDGET_MAKER_MAX_BYTES)
    throw new Error("The swap tag's maker is too large");
  const maker = parseSiteMaker(json);
  const routes = maker.addresses ?? [maker.address];
  if (maker.label.length > WIDGET_MAKER_MAX_LABEL)
    throw new Error("The swap tag's maker label is too long");
  if (
    INVISIBLE_LABEL_CHARACTER.test(maker.label.replace(FLAG_TAG_SEQUENCE, ""))
  )
    throw new Error("The swap tag's maker label has an invisible character");
  if (routes.length > WIDGET_MAKER_MAX_ROUTES)
    throw new Error("The swap tag's maker has too many routes");
  if (routes[0] !== maker.address)
    throw new Error("The maker's first route must be its address");
  if (development) return maker;
  if (!routes.every(isReleaseRoute))
    throw new Error(
      "Maker routes must be TLS WebSockets on port 443 of a DNS name",
    );
  if (maker.quoteUrl !== undefined) {
    const url = new URL(maker.quoteUrl);
    if (url.protocol !== "https:" || LOOPBACK_HOSTS.includes(url.hostname))
      throw new Error("The maker's quote URL must be a public HTTPS URL");
  }
  return maker;
}

export function makerPeerId(maker: SiteMaker): string {
  const id = peerId(maker.address);
  if (id === undefined || id === "")
    throw new Error("The maker's address has no peer ID");
  return id;
}
