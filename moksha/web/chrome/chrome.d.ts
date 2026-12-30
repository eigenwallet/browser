interface ChromeEvent<Listener> {
  addListener(listener: Listener): void;
  removeListener(listener: Listener): void;
}

interface ChromeMessageSender {
  id?: string;
  url?: string;
  origin?: string;
  tab?: { id?: number; windowId?: number };
  frameId?: number;
}

interface ChromePort {
  name: string;
  sender?: ChromeMessageSender;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ChromeEvent<(message: never) => void>;
  onDisconnect: ChromeEvent<() => void>;
}

interface ChromeExtensionContext {
  contextType: string;
  documentId?: string;
  documentUrl?: string;
  tabId: number;
  windowId: number;
  incognito: boolean;
}

declare namespace chrome {
  namespace runtime {
    const id: string;
    function getURL(path: string): string;
    function getManifest(): {
      permissions?: string[];
      host_permissions?: string[];
    };
    function sendMessage(message: unknown): Promise<unknown>;
    function connect(options?: { name: string }): ChromePort;
    function getContexts(filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }): Promise<ChromeExtensionContext[]>;
    const onMessage: ChromeEvent<
      (
        message: never,
        sender: ChromeMessageSender,
        respond: (answer: unknown) => void,
      ) => boolean | undefined
    >;
    const onConnect: ChromeEvent<(port: ChromePort) => void>;
    const onStartup: ChromeEvent<() => void>;
    const onInstalled: ChromeEvent<() => void>;
    const onUpdateAvailable: ChromeEvent<() => void>;
    function reload(): void;

    type Port = ChromePort;
    type MessageSender = ChromeMessageSender;
    type ExtensionContext = ChromeExtensionContext;
  }

  namespace offscreen {
    const hasDocument: (() => Promise<boolean>) | undefined;
    type Reason = "WORKERS" | "DOM_PARSER" | "LOCAL_STORAGE" | "BLOBS";
    function createDocument(options: {
      url: string;
      reasons: Reason[];
      justification: string;
    }): Promise<void>;
  }

  namespace tabs {
    const onUpdated: ChromeEvent<
      (tabId: number, change: { status?: string }) => void
    >;
    const onRemoved: ChromeEvent<(tabId: number) => void>;
    function create(options: { url: string }): Promise<unknown>;
  }

  namespace windows {
    const onRemoved: ChromeEvent<(windowId: number) => void>;
  }

  namespace permissions {
    const onRemoved: ChromeEvent<(permissions: unknown) => void>;
  }

  namespace storage {
    const session: {
      get(keys: string | string[] | null): Promise<Record<string, unknown>>;
      set(values: Record<string, unknown>): Promise<void>;
    };
    const local: {
      setAccessLevel(options: { accessLevel: string }): Promise<void>;
    };
  }

  namespace alarms {
    function create(name: string, info: { periodInMinutes: number }): void;
    function get(name: string): Promise<{ name: string } | undefined>;
    const onAlarm: ChromeEvent<(alarm: { name: string }) => void>;
  }

  namespace action {
    const onClicked: ChromeEvent<() => void>;
    function setBadgeText(options: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(options: { color: string }): Promise<void>;
  }

  namespace dom {
    function openOrClosedShadowRoot(element: Element): ShadowRoot | null;
  }
}
