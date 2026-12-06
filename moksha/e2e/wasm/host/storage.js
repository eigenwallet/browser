const NAMESPACE = "moksha:";

function bridgeKey(name) {
  if (!name.startsWith(NAMESPACE))
    throw new Error(`Storage name ${name} is not in the ${NAMESPACE} namespace`);
  return name.slice(NAMESPACE.length);
}

function opened(idbRequest) {
  return new Promise((resolve, reject) => {
    idbRequest.onsuccess = () => resolve(idbRequest.result);
    idbRequest.onerror = () => reject(idbRequest.error);
  });
}

async function transact(database, mode, operation) {
  const transaction = database.transaction("values", mode, {
    durability: "strict",
  });
  const idbRequest = operation(transaction.objectStore("values"));
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Storage transaction aborted"));
    transaction.onerror = () => reject(transaction.error);
  });
  return idbRequest?.result;
}

export async function indexedDbArea() {
  const open = indexedDB.open("moksha-e2e-storage", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("values");
  const database = await opened(open);

  return {
    async get(name) {
      const value = await transact(database, "readonly", (store) =>
        store.get(name),
      );
      return value === undefined ? {} : { [name]: value };
    },
    async set(items) {
      await transact(database, "readwrite", (store) => {
        for (const [name, value] of Object.entries(items))
          store.put(value, name);
      });
    },
    async remove(name) {
      await transact(database, "readwrite", (store) => store.delete(name));
    },
  };
}

function matches({ operation, keyPrefix }, call) {
  if (operation != null && operation !== call.operation) return false;
  if (keyPrefix != null && !call.key.startsWith(keyPrefix)) return false;
  return true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function faultyArea(inner) {
  let rules = [];
  const journal = [];

  const takeRule = (call) => {
    const rule = rules.find((rule) => matches(rule.matcher, call));
    if (rule?.times != null && --rule.times === 0)
      rules = rules.filter((other) => other !== rule);
    return rule;
  };

  const apply = async (call, run) => {
    const rule = takeRule(call);
    journal.push({ ...call, faultApplied: rule?.fault.kind ?? null });
    if (rule === undefined) return run();

    switch (rule.fault.kind) {
      case "Fail":
        throw new Error("Injected storage failure");
      case "QuotaExceeded":
        throw new DOMException("Injected full disk", "QuotaExceededError");
      case "LandThenFail":
        await run();
        throw new Error("Injected storage failure after the write landed");
      case "Delay":
        await sleep(rule.fault.ms);
        return run();
      default:
        throw new Error(`Unknown storage fault ${rule.fault.kind}`);
    }
  };

  const area = {
    get: (name) =>
      apply({ operation: "get", key: bridgeKey(name) }, () => inner.get(name)),
    set: (items) => {
      const names = Object.keys(items);
      if (names.length !== 1)
        throw new Error(`The bridge sets one value at a time, not ${names.length}`);
      return apply({ operation: "set", key: bridgeKey(names[0]) }, () =>
        inner.set(items),
      );
    },
    remove: (name) =>
      apply({ operation: "remove", key: bridgeKey(name) }, () =>
        inner.remove(name),
      ),
  };

  const controls = {
    setRules(next) {
      rules = next;
    },
    journal: () => journal.map((call) => ({ ...call })),
    async storedLength(key) {
      const name = NAMESPACE + key;
      const values = await inner.get(name);
      if (!Object.hasOwn(values, name)) return null;
      const value = values[name];
      if (!(value instanceof Uint8Array))
        throw new Error(`The stored value of ${key} is not bytes`);
      return value.byteLength;
    },
    async appendStoredBytes(key, bytes) {
      const name = NAMESPACE + key;
      const values = await inner.get(name);
      const value = values[name];
      if (!(value instanceof Uint8Array))
        throw new Error(`The stored value of ${key} is not bytes`);
      const torn = new Uint8Array(value.byteLength + bytes.length);
      torn.set(value);
      torn.set(bytes, value.byteLength);
      await inner.set({ [name]: torn });
      return torn.byteLength;
    },
  };

  return { area, controls };
}
