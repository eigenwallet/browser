import { adaptedRuntime } from "./runtimeAdapter";

const INSTALLED = "__mokshaPageShim";

export function installPageShim(): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  if (scope[INSTALLED] === true) return;
  scope[INSTALLED] = true;
  const api = chrome as unknown as Record<string, unknown>;
  const runtime = adaptedRuntime();
  const overrides: Record<string, unknown> = {
    runtime,
    browserAction: api.action,
    action: api.action,
  };
  scope.browser = new Proxy(api, {
    get: (target, property: string) =>
      Object.hasOwn(overrides, property)
        ? overrides[property]
        : target[property],
    has: (target, property: string) =>
      Object.hasOwn(overrides, property) || property in target,
  });
}

installPageShim();
