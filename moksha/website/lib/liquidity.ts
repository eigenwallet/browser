import { escapeHtml } from "./html.ts";

export const ENDPOINTS = ["liquidity-daily", "daily-price-stats", "list"] as const;
export type Endpoint = (typeof ENDPOINTS)[number];

const SATS = 100_000_000;
const DAY = 86_400_000;
const CHART_DAYS = 365;

interface Point {
  readonly day: number;
  readonly value: number;
}

interface Offer {
  readonly address: string;
  readonly price: number;
  readonly min: number;
  readonly max: number;
}

export interface Liquidity {
  readonly liquidityChart: string;
  readonly priceChart: string;
  readonly offerRows: string;
  readonly offers: number;
}

export function readLiquidity(files: Readonly<Record<Endpoint, string>>): Liquidity {
  const liquidity = list(files["liquidity-daily"], "liquidity-daily.json").map((item, index) => {
    const where = `liquidity-daily.json[${index}]`;
    return { day: dayOf(item["date"], where), value: number(item["totalLiquidityBtc"], `${where}.totalLiquidityBtc`) };
  });
  const prices = list(files["daily-price-stats"], "daily-price-stats.json")
    .map((item, index) => {
      const where = `daily-price-stats.json[${index}]`;
      return { day: dayOf(item["date"], where), value: number(item["avg_price"], `${where}.avg_price`) / SATS };
    })
    .filter((point) => point.value > 0);

  const offers: Offer[] = list(files.list, "list.json")
    .map((item, index) => {
      const where = `list.json[${index}]`;
      const testnet = item["testnet"];
      if (typeof testnet !== "boolean") throw new Error(`${where}.testnet is not true or false`);
      const offer = {
        testnet,
        address: text(item["multiAddr"], `${where}.multiAddr`),
        price: number(item["price"], `${where}.price`),
        min: number(item["minSwapAmount"], `${where}.minSwapAmount`),
        max: number(item["maxSwapAmount"], `${where}.maxSwapAmount`),
      };
      if (offer.price <= 0) throw new Error(`${where}.price is not above 0`);
      if (offer.min > offer.max) throw new Error(`${where}.minSwapAmount is above its maxSwapAmount`);
      return offer;
    })
    .filter((offer) => !offer.testnet)
    .sort((a, b) => a.price - b.price);

  return {
    liquidityChart: chart(liquidity, "liquidity-daily.json", (value) => `${value.toFixed(0)} BTC`),
    priceChart: chart(prices, "daily-price-stats.json", (value) => value.toFixed(4)),
    offerRows: offers.map(offerRow).join("\n"),
    offers: offers.length,
  };
}

function offerRow(offer: Offer): string {
  return `<tr><td>${address(offer.address)}</td>${cell("You get", `${xmr(offer.min / offer.price)} – <b>${xmr(offer.max / offer.price)} XMR</b>`)}${cell("You pay", `${btc(offer.min)} – ${btc(offer.max)} BTC`)}${cell("BTC per XMR", (offer.price / SATS).toFixed(6))}</tr>`;
}

function cell(label: string, html: string): string {
  return `<td class="num" data-label="${escapeHtml(label)}"><span>${html}</span></td>`;
}

function address(multiaddr: string): string {
  const [, , host] = multiaddr.split("/");
  const name = host === undefined || host === "" ? multiaddr : host.length > 28 ? `${host.slice(0, 12)}…${host.slice(-8)}` : host;
  return `<span class="host">${escapeHtml(name)}</span><code class="addr">${escapeHtml(multiaddr)}</code>`;
}

function btc(sats: number): string {
  const value = sats / SATS;
  return value >= 1 ? value.toFixed(2) : value.toFixed(4);
}

function xmr(value: number): string {
  return value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
}

function chart(all: readonly Point[], file: string, label: (value: number) => string): string {
  const newest = Math.max(...all.map((point) => point.day));
  const points = all.filter((point) => point.day > newest - CHART_DAYS * DAY).sort((a, b) => a.day - b.day);
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined || first.day === last.day) throw new Error(`${file} has fewer than two days`);

  const [width, height, left, bottom, top] = [600, 260, 64, 24, 12];
  const max = Math.max(...points.map((point) => point.value)) * 1.08;
  if (max <= 0) throw new Error(`${file} has no value above 0 in its last ${CHART_DAYS} days`);
  const x = (day: number): string => (left + ((day - first.day) / (last.day - first.day)) * (width - left)).toFixed(1);
  const y = (value: number): string => (top + (1 - value / max) * (height - top - bottom)).toFixed(1);
  const line = points.map((point) => `${x(point.day)},${y(point.value)}`).join(" ");
  const grid = [0.25, 0.5, 0.75]
    .map((part) => `<line class="grid" x1="${left}" x2="${width}" y1="${y(max * part)}" y2="${y(max * part)}"/><text class="tick end" x="${left - 8}" y="${(Number(y(max * part)) + 4).toFixed(1)}">${escapeHtml(label(max * part))}</text>`)
    .join("");
  const month = (day: number): string => new Date(day).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(`${month(first.day)} to ${month(last.day)}, now ${label(last.value)}`)}">${grid}<polygon class="area" points="${x(first.day)},${y(0)} ${line} ${x(last.day)},${y(0)}"/><polyline class="line" points="${line}"/><line class="base" x1="${left}" x2="${width}" y1="${y(0)}" y2="${y(0)}"/><text class="tick" x="${left}" y="${height - 6}">${month(first.day)}</text><text class="tick end" x="${width}" y="${height - 6}">${month(last.day)}</text></svg>`;
}

function dayOf(value: unknown, where: string): number {
  if (!Array.isArray(value)) throw new Error(`${where}.date is not a list`);
  const [year, day]: unknown[] = value;
  if (typeof year !== "number" || typeof day !== "number" || !Number.isInteger(year) || !Number.isInteger(day) || year < 2000 || year > 3000 || day < 1 || day > 366) {
    throw new Error(`${where}.date is not [year, day of the year]`);
  }
  const start = Date.UTC(year, 0, day);
  if (new Date(start).getUTCFullYear() !== year) throw new Error(`${where}.date: the year ${year} has no day ${day}`);
  return start;
}

function list(json: string, file: string): Record<string, unknown>[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new Error(`${file} is not a list`);
  return value.map((item: unknown, index) => record(item, `${file}[${index}]`));
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${where} is not an object`);
  return { ...value };
}

function number(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${where} is not a number from 0`);
  return value;
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string" || value === "" || value.length > 300) throw new Error(`${where} is not a text of 1 to 300 characters`);
  return value;
}
