export interface ExtensionMessage {
  type?: string;
  id?: string;
  network?: string;
  origin?: string;
  command?: unknown;
  result?: unknown;
  request?: unknown;
  nonce?: unknown;
  session?: string;
  tabId?: number;
  privateWindow?: boolean;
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

export function extensionApi() {
  return (
    globalThis as unknown as {
      browser: {
        storage: {
          local: {
            get(key: string | string[]): Promise<Record<string, unknown>>;
            set(values: Record<string, unknown>): Promise<void>;
            remove(key: string): Promise<void>;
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
          inIncognitoContext: boolean;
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
          }): Promise<{ id: number; windowId: number }[]>;
          create(options: {
            url: string;
            active: boolean;
          }): Promise<{ id: number; windowId: number }>;
          update(
            tabId: number,
            options: { url?: string; active?: boolean },
          ): Promise<unknown>;
          remove(tabId: number): Promise<void>;
          onRemoved: {
            addListener(listener: (tabId: number) => void): void;
            removeListener(listener: (tabId: number) => void): void;
          };
          connect(
            tabId: number,
            options: { name: string; frameId: number },
          ): ExtensionPort;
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
