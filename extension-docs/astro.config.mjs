import cloudflare from "@astrojs/cloudflare";
import { defineConfig } from "astro/config";
import { rehypeBase, rehypeCallouts, rehypeTables } from "./src/rehype.mjs";

const base = (process.env.DOCS_BASE ?? "").replace(/\/+$/, "");

export default defineConfig({
  output: "server",
  adapter: cloudflare({ imageService: "compile", imagesBindingName: false }),
  session: false,
  base: base || "/",
  trailingSlash: "ignore",
  markdown: {
    rehypePlugins: [[rehypeBase, { base }], rehypeCallouts, rehypeTables],
    shikiConfig: { theme: "github-dark-default" },
  },
  server: { host: "127.0.0.1", port: 8099 },
});
