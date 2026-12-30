import {
  adaptedRuntime,
  mergedManifest,
  unwrap,
} from "./runtimeAdapter";
import {
  extensionUrl,
  PLATFORM_CALL,
  SERVICE_WORKER_SCRIPT,
  PLATFORM_CALLS,
  PLATFORM_EVENT,
  PLATFORM_EVENTS,
  type PlatformCall,
  type PlatformEvent,
  type PlatformEventMessage,
  type PlatformResponse,
} from "./protocol";

type EventListener = (...args: never[]) => void;

async function packagedManifest(): Promise<{ permissions: string[] }> {
  const response = await fetch(chrome.runtime.getURL("manifest.json"));
  return mergedManifest(
    (await response.json()) as {
      permissions?: string[];
      host_permissions?: string[];
    },
  );
}

export async function installPlatformBridge(): Promise<void> {
  const manifest = await packagedManifest();
  const listeners = new Map<PlatformEvent, Set<EventListener>>();

  async function call(name: PlatformCall, args: unknown[]): Promise<unknown> {
    const answer = (await chrome.runtime.sendMessage({
      type: PLATFORM_CALL,
      call: name,
      args,
    } satisfies { type: string; call: PlatformCall; args: unknown[] })) as
      | PlatformResponse
      | undefined;
    if (answer === undefined)
      throw new Error(`The service worker did not answer ${name}`);
    if ("error" in answer) throw new Error(answer.error);
    return name === "tabs.sendMessage"
      ? unwrap(answer.value)
      : answer.value;
  }

  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    const event = message as PlatformEventMessage | undefined;
    if (event?.type !== PLATFORM_EVENT) return undefined;
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab !== undefined ||
      sender.frameId !== undefined ||
      sender.url !== chrome.runtime.getURL(SERVICE_WORKER_SCRIPT)
    )
      return undefined;
    for (const listener of listeners.get(event.event) ?? [])
      (listener as (...args: unknown[]) => void)(...event.args);
    return undefined;
  });

  function eventTarget(event: PlatformEvent) {
    return {
      addListener(listener: EventListener) {
        const set = listeners.get(event) ?? new Set<EventListener>();
        set.add(listener);
        listeners.set(event, set);
      },
      removeListener(listener: EventListener) {
        listeners.get(event)?.delete(listener);
      },
    };
  }

  const api: Record<string, Record<string, unknown>> = {};
  for (const name of PLATFORM_CALLS) {
    const parts = name.split(".");
    const method = parts.pop() as string;
    let namespace = api;
    for (const part of parts) {
      namespace[part] ??= {};
      namespace = namespace[part] as Record<string, Record<string, unknown>>;
    }
    (namespace as Record<string, unknown>)[method] = (...args: unknown[]) =>
      call(name, args);
  }
  for (const event of PLATFORM_EVENTS) {
    const [namespace, name] = event.split(".") as [string, string];
    api[namespace] ??= {};
    api[namespace][name] = eventTarget(event);
  }

  const scope = globalThis as unknown as Record<string, unknown>;
  const namespaces: Record<string, unknown> = {
    ...api,
    runtime: { ...adaptedRuntime(manifest), getURL: extensionUrl },
    browserAction: api.action,
    extension: { inIncognitoContext: false },
  };
  scope.browser = new Proxy({ ...namespaces }, {
    get: (target, key: string) =>
      Object.hasOwn(namespaces, key) ? namespaces[key] : target[key],
  });
}
