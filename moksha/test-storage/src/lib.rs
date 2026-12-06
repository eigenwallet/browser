#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-test-storage only supports wasm32-unknown-unknown");

use wasm_bindgen::prelude::*;

#[wasm_bindgen(inline_js = r#"
const memory = new Map();
let database;
// Count-based failure injection for `set`. See `fail_writes` and
// `land_then_fail_writes`.
let failingWrites = 0;
let landingFailingWrites = 0;
const databaseName = `moksha-extension-test-storage-${crypto.randomUUID()}`;
async function browserDatabase() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('values');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return database;
}
async function storage(operation, key, value) {
  if (operation === 'set' && failingWrites > 0) {
    failingWrites--;
    throw new Error('Injected storage write failure');
  }
  if (operation === 'set' && landingFailingWrites > 0) {
    landingFailingWrites--;
    await persist(operation, key, value);
    throw new Error('Injected storage write failure after the write landed');
  }
  return persist(operation, key, value);
}
async function persist(operation, key, value) {
  if (!['get', 'set', 'remove'].includes(operation)) throw new Error('Unknown storage operation');
  if (key.startsWith('file:') && operation === 'set' && !(value instanceof Uint8Array))
    throw new Error('File writes require typed bytes');
  if (typeof process !== 'undefined' && process.versions?.node) {
    if (operation === 'get') return memory.has(key) ? structuredClone(memory.get(key)) : null;
    if (operation === 'set') memory.set(key, structuredClone(value));
    if (operation === 'remove') memory.delete(key);
    return null;
  }
  const db = await browserDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('values', operation === 'get' ? 'readonly' : 'readwrite', {durability: 'strict'});
    const store = transaction.objectStore('values');
    const request = operation === 'get' ? store.get(key) : operation === 'set' ? store.put(value, key) : store.delete(key);
    transaction.oncomplete = () => resolve(request.result === undefined ? null : request.result);
    transaction.onabort = () => reject(transaction.error ?? new Error('Storage transaction aborted'));
    transaction.onerror = () => reject(transaction.error);
  });
}
function resetFailures() { failingWrites = 0; landingFailingWrites = 0; }
export function installStorage() {
  resetFailures();
  if (typeof globalThis.mokshaExtensionStorage !== 'function') restoreStorage();
}
export function restoreStorage() {
  resetFailures();
  globalThis.mokshaExtensionStorage = storage;
}
export function failWrites(count) { failingWrites = count; }
export function landThenFailWrites(count) { landingFailingWrites = count; }
"#)]
extern "C" {
    #[wasm_bindgen(js_name = installStorage)]
    pub fn install();
    #[wasm_bindgen(js_name = restoreStorage)]
    pub fn restore();
    #[wasm_bindgen(js_name = failWrites)]
    pub fn fail_writes(count: u32);
    #[wasm_bindgen(js_name = landThenFailWrites)]
    pub fn land_then_fail_writes(count: u32);
}
