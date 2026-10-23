/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MAINNET_SYNC_SERVER_URLS?: string;
  readonly VITE_TESTNET_SYNC_SERVER_URLS?: string;
  readonly VITE_MAKER_ADDRESS?: string;
  readonly VITE_MOKSHA_VERSION: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
