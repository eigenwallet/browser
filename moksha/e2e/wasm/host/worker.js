import init, { start } from "/pkg/moksha_e2e_wasm.js";

self.addEventListener(
  "message",
  async (event) => {
    const { wsUrl } = event.data ?? {};
    if (!wsUrl) {
      console.error("e2e-wasm worker: missing wsUrl in startup message");
      return;
    }

    try {
      await init();
      start(wsUrl);
    } catch (error) {
      console.error("e2e-wasm worker init/start failed:", error);
    }
  },
  { once: true },
);
