import react from "@vitejs/plugin-react";
import { internalIpV4 } from "internal-ip";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { watch } from "vite-plugin-watch";
import path from "path";
import topLevelAwait from "vite-plugin-top-level-await";

const mobile = !!/android|ios/.exec(process.env.TAURI_ENV_PLATFORM);

const TYPESHARED_CRATES = [
  "../swap/src",
  "../swap-bob/src",
  "../moksha/protocol/src",
];

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  plugins: [
    react({
      babel: {
        plugins: ["babel-plugin-react-compiler"],
      },
    }),
    tsconfigPaths(),
    topLevelAwait(),
    watch({
      pattern: TYPESHARED_CRATES.map((crate) => `${crate}/**/*`),
      command: "yarn run gen-bindings",
      silent: true,
    }),
    {
      name: "watch-swap",
      configureServer(server) {
        for (const crate of TYPESHARED_CRATES) {
          server.watcher.add(path.resolve(__dirname, crate));
        }
      },
    },
  ],
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: mobile ? "0.0.0.0" : false,
    hmr: mobile
      ? {
          protocol: "ws",
          host: await internalIpV4(),
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**", "!../swap/**/*"],
    },
  },
}));
