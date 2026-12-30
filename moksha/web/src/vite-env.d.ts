/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ALLOW_UNSIGNED_EXTENSION: "0" | "1";
  readonly VITE_GIT_COMMIT: string;
  readonly VITE_SITE_MAKER?: string;
  readonly VITE_SITE_URL: string;
  readonly VITE_ALERT_URL?: string | null;
  readonly VITE_WEBSITE_URL?: string | null;
  readonly VITE_LATEST_RELEASE_URL?: string | null;
  readonly VITE_EXTENSION_BROWSER: "firefox" | "chrome" | "";
  readonly VITE_EXTENSION_DEVELOPMENT: boolean;
  readonly VITE_MAINNET_SYNC_SERVER_URLS?: string;
  readonly VITE_TESTNET_SYNC_SERVER_URLS?: string;
  readonly VITE_MAKER_ADDRESS?: string;
  readonly VITE_MOKSHA_VERSION: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "virtual:moksha-site-config" {
  const config: {
    network: "mainnet" | "testnet";
    development: boolean;
    grantLoopback: boolean;
    standardOrigins: string[];
    defaultOrigins: string[];
    installOrigins: string[];
  };
  export default config;
}
