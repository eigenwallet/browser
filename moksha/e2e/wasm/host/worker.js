import init, { start } from "/pkg/moksha_e2e_wasm.js";

const wsUrl = new URL(import.meta.url).searchParams.get("ws");
if (!wsUrl) {
  console.error("e2e-wasm worker: missing ?ws= query parameter");
} else {
  try {
    await init();
    start(wsUrl);
  } catch (error) {
    console.error("e2e-wasm worker init/start failed:", error);
  }
}
