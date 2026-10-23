import { expect, it } from "vitest";
import { parseSiteMaker } from "./siteMaker";

it("uses the operator's single maker and quote endpoint", () => {
  const maker = {
    label: "Local maker",
    address: "/dns4/maker.onion/tcp/80/ws/p2p/peer",
    quoteUrl: "http://maker.onion/quote",
  };
  expect(parseSiteMaker(JSON.stringify(maker))).toEqual(maker);
});

it.each([
  "[]",
  '[{"label":"One","address":"/p2p/one"},{"label":"Two","address":"/p2p/two"}]',
  "null",
  "{}",
  '{"label":"Maker","address":"/p2p/"}',
  '{"label":"Maker","address":"/p2p/peer","addresses":[]}',
  '{"label":"Maker","address":"/p2p/peer","addresses":["/p2p/another"]}',
  '[{"label":"Incomplete"}]',
  '{"label":"Maker","address":"/p2p/peer","quoteUrl":"javascript:alert(1)"}',
])(
  "rejects invalid configuration instead of choosing default makers: %s",
  (value) => {
    expect(() => parseSiteMaker(value)).toThrow();
  },
);
