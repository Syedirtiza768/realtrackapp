/// <reference types="vite/client" />

interface ImportMetaEnv {
    // The VITE_INGESTION_* variables went with the Ingestion page on 2026-12-19.
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
