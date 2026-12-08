/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** POA's address when FlightDeck is not served from POA itself (empty: same origin). */
  readonly VITE_POA_URL?: string;
}
