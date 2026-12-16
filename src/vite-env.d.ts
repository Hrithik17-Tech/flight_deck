/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** FlightDeck's API, eg https://flightdeck-api.onrender.com. Empty: same address as the page (dev proxy). */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
