import { Marked, type Token, type Tokens } from "marked";
import { escapeHtml } from "./html.ts";

const ALLOWED: ReadonlyMap<string, readonly string[]> = new Map([
  ["a", ["href"]],
  ["blockquote", []],
  ["br", []],
  ["code", []],
  ["del", []],
  ["em", []],
  ["h4", []],
  ["h5", []],
  ["h6", []],
  ["hr", []],
  ["li", []],
  ["ol", ["start"]],
  ["p", []],
  ["pre", []],
  ["strong", []],
  ["table", []],
  ["tbody", []],
  ["td", ["align"]],
  ["th", ["align"]],
  ["thead", []],
  ["tr", []],
  ["ul", []],
]);
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

export interface Changelog {
  readonly html: string;
  readonly versions: readonly string[];
}

interface Section {
  readonly heading: Tokens.Heading;
  readonly body: Token[];
}

const marked = new Marked({
  gfm: true,
  renderer: {
    html({ text, block }) {
      return block ? `<p>${escapeHtml(text.trim())}</p>\n` : escapeHtml(text);
    },
    text(token) {
      return "tokens" in token && token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text);
    },
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens);
      return SAFE_URL.test(href) ? `<a href="${escapeHtml(href)}">${text}</a>` : text;
    },
    image({ href, text }) {
      return SAFE_URL.test(href) ? `<a href="${escapeHtml(href)}">${escapeHtml(text || href)}</a>` : escapeHtml(text);
    },
    code({ text }) {
      return `<pre><code>${escapeHtml(text.replace(/\n$/, ""))}</code></pre>\n`;
    },
    checkbox({ checked }) {
      return checked ? "[x] " : "[ ] ";
    },
    heading({ tokens, depth }) {
      const level = Math.min(depth + 1, 6);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
  },
});

export function renderChangelog(markdown: string, prefix: string, file: string): Changelog {
  const tokens = marked.lexer(markdown);

  const sections: Section[] = [];
  for (const token of tokens) {
    const last = sections.at(-1);
    if (token.type === "heading" && isHeading(token) && token.depth <= 2) {
      sections.push({ heading: token, body: [] });
    } else if (last && token.type !== "def") {
      last.body.push(token);
    }
  }
  const versions: string[] = [];
  const articles: string[] = [];
  for (const { heading, body } of sections) {
    if (heading.depth === 1) continue;
    const match = /^\[?([^\]\s]+)\]?(?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/.exec(heading.text);
    const empty = body.every((token) => token.type === "space");
    if (match?.[1]?.toLowerCase() === "unreleased" && empty) continue;
    const version = match?.[1] ?? heading.text;
    versions.push(version);
    const link = Object.hasOwn(tokens.links, version.toLowerCase()) ? tokens.links[version.toLowerCase()]?.href : undefined;
    const name = link && SAFE_URL.test(link) ? `<a href="${escapeHtml(link)}">${escapeHtml(version)}</a>` : escapeHtml(version);
    const day = match?.[2];
    const date = day ? ` <time datetime="${day}">${day}</time>` : "";
    const notes = empty ? "" : `\n<div class="notes">\n${checkTags(marked.parser(body), file)}</div>`;
    articles.push(`<article class="rel" id="${prefix}-${slug(version)}">\n<h3>${name}${date}</h3>${notes}\n</article>`);
  }
  if (versions.length === 0) throw new Error(`${file} has no "## [X.Y.Z] - YYYY-MM-DD" sections`);
  return { html: articles.join("\n"), versions };
}

function isHeading(token: Token): token is Tokens.Heading {
  return token.type === "heading" && typeof token["depth"] === "number" && typeof token["text"] === "string";
}

function slug(version: string): string {
  return version.toLowerCase().replace(/[^a-z0-9.]+/g, "-");
}

function checkTags(html: string, file: string): string {
  const tag = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z]+="[^"<>]*")*)\s*>/g;
  let tags = 0;
  for (const [match, , name, attributes] of html.matchAll(tag)) {
    if (name === undefined || attributes === undefined) throw new Error(`${file}: cannot read the tag ${match}`);
    tags++;
    const allowed = ALLOWED.get(name);
    if (!allowed) throw new Error(`${file}: the rendered changelog has a <${name}> tag`);
    for (const [pair, attribute, value] of attributes.matchAll(/([a-z]+)="([^"]*)"/g)) {
      if (attribute === undefined || value === undefined) throw new Error(`${file}: cannot read the attribute ${pair}`);
      if (!allowed.includes(attribute)) throw new Error(`${file}: the rendered changelog has a <${name} ${attribute}> attribute`);
      if (attribute === "href" && !SAFE_URL.test(value)) throw new Error(`${file}: the rendered changelog links to ${value}`);
    }
  }
  if (html.split("<").length - 1 !== tags) throw new Error(`${file}: the rendered changelog has a < that is not an allowed tag`);
  return html;
}
