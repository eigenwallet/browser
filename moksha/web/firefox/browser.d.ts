interface ExtensionSender {
  id?: string;
  url?: string;
  tab?: ExtensionTab;
  frameId?: number;
}

interface ExtensionTab {
  id: number;
  windowId: number;
  url?: string;
  title?: string;
  incognito: boolean;
}

interface ExtensionContentScript {
  id: string;
  matches?: string[];
  js?: string[];
  runAt?: "document_start";
  allFrames?: boolean;
  persistAcrossSessions?: boolean;
}

interface ExtensionWindow {
  id?: number;
  focused?: boolean;
  left?: number;
  top?: number;
  width?: number;
}

interface ExtensionEvent<Listener> {
  addListener(listener: Listener): void;
}

interface ExtensionPort {
  name: string;
  sender?: ExtensionSender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ExtensionEvent<(message: ExtensionPortMessage) => void>;
  onDisconnect: ExtensionEvent<() => void>;
}

interface ExtensionPortMessage {
  type?: string;
  origin?: string;
  network?: string;
  session?: string;
  buildCommit?: string;
  data?: string;
  [field: string]: unknown;
}

interface ExtensionStorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface ExtensionBrowser {
  runtime: {
    id: string;
    getURL(path: string): string;
    getManifest(): { permissions: string[] };
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: ExtensionEvent<
      (
        message: Record<string, unknown> | undefined,
        sender: ExtensionSender,
      ) => Promise<unknown> | undefined
    >;
    onConnect: ExtensionEvent<(port: ExtensionPort) => void>;
  };
  tabs: {
    query(query: { url?: string | string[] }): Promise<ExtensionTab[]>;
    create(options: {
      url: string;
      active?: boolean;
      windowId?: number;
    }): Promise<ExtensionTab>;
    update(tabId: number, options: { active?: boolean }): Promise<unknown>;
    reload(tabId: number): Promise<void>;
    sendMessage(
      tabId: number,
      message: unknown,
      options: { frameId: number },
    ): Promise<unknown>;
  };
  windows: {
    create(options: {
      url: string;
      type: "popup";
      width: number;
      height: number;
      left?: number;
      top?: number;
      incognito: boolean;
    }): Promise<ExtensionWindow>;
    update(
      windowId: number,
      options: {
        focused?: boolean;
        left?: number;
        top?: number;
        state?: "normal" | "minimized";
      },
    ): Promise<unknown>;
    get(windowId: number): Promise<ExtensionWindow>;
    getLastFocused(options: {
      windowTypes: "normal"[];
    }): Promise<ExtensionWindow>;
    remove(windowId: number): Promise<void>;
    onRemoved: ExtensionEvent<(windowId: number) => void>;
  };
  scripting: {
    executeScript(options: {
      target: { tabId: number; frameIds: number[] };
      files: string[];
    }): Promise<unknown>;
    registerContentScripts(scripts: ExtensionContentScript[]): Promise<void>;
    getRegisteredContentScripts(): Promise<ExtensionContentScript[]>;
    unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
  };
  permissions: {
    contains(permissions: { origins: string[] }): Promise<boolean>;
    remove(permissions: { origins: string[] }): Promise<boolean>;
    getAll(): Promise<{ permissions?: string[]; origins?: string[] }>;
    onRemoved: ExtensionEvent<() => void>;
  };
  browserAction: {
    onClicked: ExtensionEvent<() => void>;
  };
  storage: {
    session: ExtensionStorageArea;
  };
}

declare const browser: ExtensionBrowser;
