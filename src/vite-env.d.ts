/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ADAPTER?: 'sample' | 'http';
  readonly VITE_HTTP_BASE_URL?: string;
  readonly VITE_HTTP_TOKEN?: string;
  /** What the ensemble calls itself in its answers. Default: Ensemble. */
  readonly VITE_ENSEMBLE_NAME?: string;
  readonly VITE_NOTES_AUTHORS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
