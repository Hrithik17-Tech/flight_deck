/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** POA's address when FlightDeck is not served from POA itself (empty: same origin). */
  readonly VITE_POA_URL?: string;
  /** FlightDeck's API, eg https://flightdeck-api.onrender.com. Empty: same address as the page (dev proxy). */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
