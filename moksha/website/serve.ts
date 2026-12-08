#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, posix, resolve } from "node:path";

const HOST = "127.0.0.1";
const PORT = 4827;
const USAGE = "Usage: node serve.ts <build-folder>";

const TYPES: ReadonlyMap<string, string> = new Map([
  [".html", "text/html"],
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".json", "application/json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".ico", "image/vnd.microsoft.icon"],
  [".txt", "text/plain"],
  [".asc", "application/pgp-signature"],
  [".xpi", "application/x-xpinstall"],
]);
const UNKNOWN_TYPE = "application/octet-stream";

type HeaderLine = { readonly name: string; readonly value: string } | { readonly name: string; readonly remove: true };

interface Rule {
  readonly pattern: RegExp;
  readonly lines: HeaderLine[];
}

interface Header {
  readonly name: string;
  readonly value: string;
}

function parseRules(text: string, file: string): Rule[] {
  const rules: Rule[] = [];
  text.split(/\r\n|\r|\n/).forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    if (!/^\s/.test(line)) {
      const pattern = new RegExp(`^${trimmed.split("*").map(escapeRegExp).join(".*")}$`);
      rules.push({ pattern, lines: [] });
      return;
    }
    const rule = rules.at(-1);
    if (!rule) throw new Error(`${where}: the header line "${trimmed}" comes before any URL pattern`);
    if (trimmed.startsWith("! ")) {
      rule.lines.push({ name: trimmed.slice(2).trim(), remove: true });
      return;
    }
    const colon = trimmed.indexOf(":");
    if (colon < 0) throw new Error(`${where}: "${trimmed}" is not "Name: value" or "! Name"`);
    rule.lines.push({ name: trimmed.slice(0, colon).trim(), value: trimmed.slice(colon + 1).trim() });
  });
  return rules;
}

function headersFor(rules: readonly Rule[], urlPath: string): Map<string, Header> {
  const headers = new Map<string, Header>();
  for (const { pattern, lines } of rules) {
    if (!pattern.test(urlPath)) continue;
    for (const line of lines) {
      const key = line.name.toLowerCase();
      if ("remove" in line) {
        headers.delete(key);
        continue;
      }
      const earlier = headers.get(key);
      headers.set(key, { name: line.name, value: earlier ? `${earlier.value}, ${line.value}` : line.value });
    }
  }
  return headers;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fileOf(folder: string, urlPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes("\\")) return undefined;
  const words = posix
    .normalize(decoded)
    .split("/")
    .filter((word) => word !== "" && word !== "." && word !== "..");
  const file = join(folder, ...words);
  return decoded.trimEnd().endsWith("/") ? `${file}/` : file;
}

const args = process.argv.slice(2);
const [folderArg] = args;
if (args.length !== 1 || folderArg === undefined) {
  console.error(USAGE);
  process.exit(1);
}
const folder = resolve(folderArg);
const headersFile = join(folder, "_headers");
const headersInfo = await stat(headersFile).catch(() => undefined);
if (!headersInfo?.isFile()) {
  console.error(`${headersFile} is missing. Give the folder that build.ts wrote with --out.`);
  process.exit(1);
}
const server = createServer((request, response) => {
  handle(request, response).catch((error: unknown) => {
    console.error(`${request.method} ${request.url}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    if (response.headersSent) response.destroy();
    else sendError(response, 500, new Map(), error instanceof Error ? error.message : String(error));
  });
});
server.on("error", (error) => {
  console.error(`serve.ts: cannot serve on http://${HOST}:${PORT}/: ${error.message}`);
  process.exit(1);
});
server.listen(PORT, HOST, () => console.log(`Serving ${folderArg} on http://${HOST}:${PORT}/`));

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  response.on("finish", () => console.error(`${new Date().toISOString()} "${request.method} ${request.url}" ${response.statusCode}`));
  const url = request.url;
  if (url === undefined) throw new Error("the request has no URL");
  const [urlPath, query] = splitOnce(url, "?");
  const rules = parseRules(await readFile(headersFile, "utf8"), headersFile);
  const headers = headersFor(rules, urlPath);
  const head = request.method === "HEAD";
  if (request.method !== "GET" && !head) {
    sendError(response, 501, headers, `Unsupported method ${request.method}`);
    return;
  }

  let file = fileOf(folder, urlPath);
  if (file === undefined) {
    sendError(response, 400, headers, "The path is not valid percent-encoding");
    return;
  }
  let info = await stat(file).catch(() => undefined);
  if (info?.isDirectory()) {
    if (!urlPath.endsWith("/")) {
      response.setHeader("Location", `${urlPath.replace(/^\/+/, "/")}/${query === undefined ? "" : `?${query}`}`);
      send(response, 301, headers, undefined, "");
      return;
    }
    file = join(file, "index.html");
    info = await stat(file).catch(() => undefined);
  }
  if (!info?.isFile() || file.endsWith("/")) {
    sendError(response, 404, headers, "File not found");
    return;
  }

  const type = headers.get("content-type")?.value ?? TYPES.get(extname(file).toLowerCase()) ?? UNKNOWN_TYPE;
  writeHead(response, 200, headers, type);
  response.setHeader("Content-Length", info.size);
  response.setHeader("Last-Modified", info.mtime.toUTCString());
  if (head) {
    response.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", (error) => {
    console.error(`${file}: ${error.message}`);
    response.destroy(error);
  });
  stream.pipe(response);
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const index = text.indexOf(separator);
  return index < 0 ? [text, undefined] : [text.slice(0, index), text.slice(index + separator.length)];
}

function writeHead(response: ServerResponse, status: number, headers: ReadonlyMap<string, Header>, type: string | undefined): void {
  response.statusCode = status;
  for (const [key, { name, value }] of headers) {
    if (key !== "content-type" && key !== "cache-control") response.setHeader(name, value);
  }
  if (type !== undefined) response.setHeader("Content-Type", type);
  response.setHeader("Cache-Control", "no-store");
}

function send(response: ServerResponse, status: number, headers: ReadonlyMap<string, Header>, type: string | undefined, body: string): void {
  writeHead(response, status, headers, type);
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.end(body);
}

function sendError(response: ServerResponse, status: number, headers: ReadonlyMap<string, Header>, message: string): void {
  send(response, status, headers, "text/html;charset=utf-8", `<!DOCTYPE html>\n<title>${status}</title>\n<h1>${status} ${escapeHtml(message)}</h1>\n`);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}
