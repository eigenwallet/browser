import { expect, it } from "vitest";
import {
  configuredMaker,
  makerPeerId,
  parseWidgetMaker,
  storedSwapMakerAddress,
  WIDGET_MAKER_MAX_BYTES,
  WIDGET_MAKER_MAX_ROUTES,
} from "@/makerConfig";

const PEER = "12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K";
const route = (host: string, transport = "wss") =>
  `/dns4/${host}/tcp/443/${transport}/p2p/${PEER}`;
const tag = (maker: object) =>
  JSON.stringify({ label: "Maker", address: route("maker.test"), ...maker });
const release = (maker: object) => parseWidgetMaker(tag(maker), false);

it("reads a public maker from a tag", () => {
  const maker = {
    label: "Maker",
    address: route("maker.test"),
    addresses: [route("maker.test"), route("backup.test", "tls/ws")],
    quoteUrl: "https://maker.test/quote",
  };
  expect(parseWidgetMaker(JSON.stringify(maker), false)).toEqual(maker);
  expect(makerPeerId(maker)).toBe(PEER);
});

it.each([null, undefined, 7, { label: "Maker" }])(
  "refuses a tag whose maker attribute is %j",
  (attribute) => {
    expect(() => parseWidgetMaker(attribute, false)).toThrow(
      "no maker attribute",
    );
  },
);

it("refuses a maker over the size limit, before it is parsed", () => {
  expect(() =>
    parseWidgetMaker("x".repeat(WIDGET_MAKER_MAX_BYTES + 1), true),
  ).toThrow("too large");
  expect(() =>
    parseWidgetMaker("€".repeat(WIDGET_MAKER_MAX_BYTES / 2), true),
  ).toThrow("too large");
});

it("refuses a long label, too many routes, and a first route that is not the address", () => {
  expect(() => release({ label: "M".repeat(65) })).toThrow("label is too long");
  const routes = Array.from({ length: WIDGET_MAKER_MAX_ROUTES + 1 }, (_, n) =>
    n === 0 ? route("maker.test") : route(`backup${n}.test`),
  );
  expect(() => release({ addresses: routes })).toThrow("too many routes");
  expect(() =>
    release({ addresses: [route("backup.test"), route("maker.test")] }),
  ).toThrow("first route must be its address");
  expect(() =>
    parseWidgetMaker(
      tag({ addresses: [route("backup.test"), route("maker.test")] }),
      true,
    ),
  ).toThrow("first route must be its address");
});

it.each([
  "Maker\u0000",
  "Maker\n",
  "Maker\u007f",
  "Maker\u0085",
  "Maker\u2028",
  "Maker\u2029",
  ...[
    0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066,
    0x2067, 0x2068, 0x2069,
  ].map((bidi) => `Mak${String.fromCodePoint(bidi)}er`),
  "Mak\u200ber",
  "Mak\u2060er",
  "\ufeffMaker",
  "Mak\u00ader",
  "Maker\u{e0068}\u{e0069}",
  "Maker \u{1f3f4}\u{e0067}\u{e0062}",
  "Maker \u{e0067}\u{e0062}\u{e007f}",
  "Maker \u{1f3f4}\u{e007f}",
  "Maker \u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}\u{e007f}",
  "Maker \u{1f3f4}\u{e0050}\u{e0061}\u{e0079}\u{e0020}\u{e006d}\u{e0065}\u{e0021}\u{e007f}",
  "Maker \u{1f3f4}\u{e0067}\u{e0062}\u{e005f}\u{e007f}",
  "Maker \u{1f3f4}\u{e0070}\u{e0061}\u{e0079}\u{e006d}\u{e0065}\u{e006e}\u{e006f}\u{e0077}\u{e007f}",
  "Maker \u{1f3f4}\u{e0061}\u{e0062}\u{e0063}\u{e0064}\u{e0065}\u{e0066}\u{e0067}\u{e007f}",
  "Maker \u{1f3f4}\u{e0030}\u{e0036}\u{e0063}\u{e0061}\u{e007f}",
  "Maker \u{1f3f4}\u{e0067}\u{e0062}\u{e007f}",
])("refuses the label %j, which has an invisible character", (label) => {
  expect(() => release({ label })).toThrow("invisible character");
  expect(() => parseWidgetMaker(tag({ label }), true)).toThrow(
    "invisible character",
  );
});

it.each([
  "Café Maker 🍊",
  "Maker \u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
  "Maker \u{1f469}\u200d\u{1f4bb}",
  "Maker \u{1f3f3}\ufe0f\u200d\u{1f308}",
  "Maker \u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
  "Maker 🏴󠁧󠁢󠁳󠁣󠁴󠁿",
  "Maker \u{1f3f4}\u{e0075}\u{e0073}\u{e0030}\u{e0036}\u{e007f}",
  "Maker \u{1f3f4}\u{e0061}\u{e0062}\u{e0031}\u{e007f}",
  "Maker \u{1f3f4}\u{e0061}\u{e0062}\u{e0063}\u{e0064}\u{e0065}\u{e0066}\u{e007f}",
  "\u{1f3f4}\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} \u2764\ufe0f",
  "\u0645\u06cc\u200c\u0633\u0627\u0632\u0645",
])("accepts the label %j", (label) => {
  expect(release({ label }).label).toBe(label);
});

it.each([
  route("maker.test", "wss"),
  route("maker.test", "tls/ws"),
  route("maker.test", "x-parity-wss/%2Fcaptcha-protected"),
  route("maker.test").replace("/dns4/", "/dns6/"),
])("accepts the release route %s", (address) => {
  expect(release({ address }).address).toBe(address);
});

it.each([
  ["plain WebSocket", route("maker.test", "ws")],
  ["another port", route("maker.test").replace("/tcp/443/", "/tcp/8443/")],
  [
    "an IP address",
    route("maker.test").replace("/dns4/maker.test", "/ip4/10.0.0.1"),
  ],
  ["loopback", `/ip4/127.0.0.1/tcp/443/wss/p2p/${PEER}`],
  ["localhost DNS", route("localhost")],
  ["localhost subdomain", route("maker.localhost")],
  ["a relay suffix", `${route("maker.test")}/p2p-circuit/p2p/${PEER}`],
  ["no transport", `/dns4/maker.test/tcp/443/p2p/${PEER}`],
])("refuses a release route with %s", (_name, address) => {
  expect(() => release({ address })).toThrow(
    "Maker routes must be TLS WebSockets on port 443 of a DNS name",
  );
});

it("checks every route of a release maker, not only the first", () => {
  expect(() =>
    release({ addresses: [route("maker.test"), route("backup.test", "ws")] }),
  ).toThrow("Maker routes must be TLS WebSockets");
});

it.each([
  "http://maker.test/quote",
  "https://localhost/quote",
  "https://127.0.0.1/quote",
  "https://[::1]/quote",
])("refuses the release quote URL %s", (quoteUrl) => {
  expect(() => release({ quoteUrl })).toThrow("public HTTPS URL");
});

it("refuses a quote URL with credentials in every build", () => {
  for (const development of [true, false])
    expect(() =>
      parseWidgetMaker(
        tag({ quoteUrl: "https://user:pass@maker.test/quote" }),
        development,
      ),
    ).toThrow("without credentials");
});

it("accepts a loopback maker in a development build only", () => {
  const maker = {
    label: "Harness maker",
    address: `/ip4/127.0.0.1/tcp/9939/ws/p2p/${PEER}`,
    quoteUrl: "http://127.0.0.1:9940/quote",
  };
  expect(parseWidgetMaker(JSON.stringify(maker), true)).toEqual(maker);
  expect(() => parseWidgetMaker(JSON.stringify(maker), false)).toThrow();
});

it("uses the configured maker, and the network's default without one", () => {
  const address = route("asb.example.org");
  expect(configuredMaker("mainnet", undefined, undefined).label).toBe(
    "MyExchange",
  );
  expect(configuredMaker("testnet", undefined, address)).toEqual({
    label: "Swap maker",
    address,
  });
  const site = JSON.stringify({ label: "Site", address });
  expect(configuredMaker("testnet", site, undefined).label).toBe("Site");
  expect(configuredMaker("testnet", site, address).label).toBe("Site");
});

it("refuses a maker address that conflicts with the configured maker", () => {
  const site = JSON.stringify({ label: "Site", address: route("a.test") });
  expect(() => configuredMaker("testnet", site, route("b.test"))).toThrow(
    "VITE_MAKER_ADDRESS conflicts with VITE_SITE_MAKER",
  );
});

it("shows the build's address only for a swap with the build's maker", () => {
  const build = route("a.test");
  expect(storedSwapMakerAddress(build, PEER)).toBe(build);
  expect(storedSwapMakerAddress(build, "12D3KooWOther")).toBe(
    "/p2p/12D3KooWOther",
  );
  expect(storedSwapMakerAddress(build, undefined)).toBeNull();
});
