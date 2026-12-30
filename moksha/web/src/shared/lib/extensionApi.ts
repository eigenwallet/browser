export interface ExtensionMessage {
  type?: string;
  [field: string]: unknown;
}
export interface ExtensionPort {
  name: string;
  sender?: {
    id?: string;
    url?: string;
    tab?: { id?: number };
    frameId?: number;
  };
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: {
    addListener(listener: (message: ExtensionMessage) => void): void;
  };
  onDisconnect: { addListener(listener: () => void): void };
}

type TabUpdateListener = (
  tabId: number,
  change: { url?: string; title?: string },
) => void;

export function extensionApi() {
  return (
    globalThis as unknown as {
      browser: {
        storage: {
          local: {
            get(key: string | string[]): Promise<Record<string, unknown>>;
            set(values: Record<string, unknown>): Promise<void>;
            remove(key: string | string[]): Promise<void>;
          };
          session: {
            get(key: string | string[]): Promise<Record<string, unknown>>;
            set(values: Record<string, unknown>): Promise<void>;
            remove(key: string | string[]): Promise<void>;
          };
          onChanged: {
            addListener(
              listener: (changes: unknown, area: string) => void,
            ): void;
            removeListener(
              listener: (changes: unknown, area: string) => void,
            ): void;
          };
        };
        extension: {
          isAllowedIncognitoAccess(): Promise<boolean>;
        };
        permissions: {
          request(permissions: { origins: string[] }): Promise<boolean>;
        };
        browserAction: {
          getUserSettings(): Promise<{ isOnToolbar?: boolean }>;
          onUserSettingsChanged?: {
            addListener(listener: () => void): void;
            removeListener(listener: () => void): void;
          };
        };
        tabs: {
          query(query: {
            url: string;
          }): Promise<{ id: number; windowId: number; url?: string }[]>;
          create(options: {
            url: string;
            active: boolean;
          }): Promise<{ id: number; windowId: number; url?: string }>;
          update(
            tabId: number,
            options: { url?: string; active?: boolean },
          ): Promise<unknown>;
          remove(tabId: number): Promise<void>;
          onCreated: {
            addListener(listener: () => void): void;
            removeListener(listener: () => void): void;
          };
          onUpdated: {
            addListener(listener: TabUpdateListener): void;
            removeListener(listener: TabUpdateListener): void;
          };
          onRemoved: {
            addListener(listener: (tabId: number) => void): void;
            removeListener(listener: (tabId: number) => void): void;
          };
          sendMessage(
            tabId: number,
            message: unknown,
            options: { frameId: number },
          ): Promise<unknown>;
        };
        windows: {
          update(
            windowId: number,
            options: { focused: boolean },
          ): Promise<unknown>;
        };
        runtime: {
          id: string;
          getURL(path: string): string;
          sendMessage(message: unknown): Promise<unknown>;
          connect(options: { name: string }): ExtensionPort & {
            error?: { message?: string } | null;
          };
          onMessage: {
            removeListener(
              listener: (
                message: ExtensionMessage,
                sender: NonNullable<ExtensionPort["sender"]>,
              ) => unknown,
            ): void;
            addListener(
              listener: (
                message: ExtensionMessage,
                sender: NonNullable<ExtensionPort["sender"]>,
              ) => unknown,
            ): void;
          };
          onConnect: {
            addListener(listener: (port: ExtensionPort) => void): void;
          };
        };
      };
    }
  ).browser;
}
