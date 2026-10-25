import node from "@astrojs/node";
import { defineConfig } from "astro/config";
import { rehypeBase, rehypeCallouts, rehypeTables } from "./src/rehype.mjs";

const base = (process.env.DOCS_BASE ?? "").replace(/\/+$/, "");

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  base: base || "/",
  trailingSlash: "ignore",
  markdown: {
    rehypePlugins: [[rehypeBase, { base }], rehypeCallouts, rehypeTables],
    shikiConfig: { theme: "github-dark-default" },
  },
  server: { host: "127.0.0.1", port: 8099 },
});
