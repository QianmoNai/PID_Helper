import type { PidApi } from "@main/preload";

declare global {
  interface Window {
    pidApi: PidApi;
  }
}

export {};
