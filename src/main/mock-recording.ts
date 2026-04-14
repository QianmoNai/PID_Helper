import type { PersistedReplaySample } from "@shared/types";
import { MOCK_PORT_PATH } from "@shared/constants";

export const mockReplayRecording: PersistedReplaySample[] = Array.from(
  { length: 180 },
  (_, index) => {
    const target = 30 + Math.sin(index / 10) * 6;
    const actual = 29 + Math.sin(index / 10 - 0.6) * 5.5 + Math.cos(index / 18) * 0.8;
    return {
      target: Number(target.toFixed(3)),
      actual: Number(actual.toFixed(3))
    };
  }
);
