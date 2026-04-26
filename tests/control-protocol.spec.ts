import { describe, expect, it } from "vitest";
import {
  CONTROL_FRAME_BYTE_LENGTH,
  buildControlCommandFrame,
  parseControlCommandFrame
} from "@shared/control-protocol";

describe("control-protocol", () => {
  it("builds and parses fixed-length float32 PID command frames", () => {
    const frame = buildControlCommandFrame("PID", [1.2345, 0.0678, 0.0091], 7);
    const parsed = parseControlCommandFrame(frame);

    expect(frame).toHaveLength(CONTROL_FRAME_BYTE_LENGTH);
    expect(parsed).toMatchObject({
      command: "PID",
      sequence: 7
    });
    expect(parsed?.args[0]).toBeCloseTo(1.2345, 6);
    expect(parsed?.args[1]).toBeCloseTo(0.0678, 6);
    expect(parsed?.args[2]).toBeCloseTo(0.0091, 6);
  });

  it("rejects frames with an invalid checksum", () => {
    const frame = buildControlCommandFrame("OUT", [0.24, 0, 0], 2);
    frame[frame.length - 1] ^= 0xff;

    expect(parseControlCommandFrame(frame)).toBeNull();
  });
});
