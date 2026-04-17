import { describe, expect, it } from "vitest";
import { RollingSampleBuffer } from "@shared/rolling-buffer";

describe("RollingSampleBuffer", () => {
  it("clips the history window by maxPoints under continuous samples", () => {
    const buffer = new RollingSampleBuffer({
      maxPoints: 3,
      maxAgeMs: 10_000
    });

    buffer.append({
      sampleTimestampMs: 100,
      target: 1,
      actual: 1,
      input: 0.1,
      error: 0,
      receivedAt: 100
    });
    buffer.append({
      sampleTimestampMs: 200,
      target: 2,
      actual: 2,
      input: 0.2,
      error: 0,
      receivedAt: 200
    });
    buffer.append({
      sampleTimestampMs: 300,
      target: 3,
      actual: 3,
      input: 0.3,
      error: 0,
      receivedAt: 300
    });
    buffer.append({
      sampleTimestampMs: 400,
      target: 4,
      actual: 4,
      input: 0.4,
      error: 0,
      receivedAt: 400
    });

    expect(buffer.snapshot(400)).toEqual([
      { sampleTimestampMs: 200, target: 2, actual: 2, input: 0.2, error: 0, receivedAt: 200 },
      { sampleTimestampMs: 300, target: 3, actual: 3, input: 0.3, error: 0, receivedAt: 300 },
      { sampleTimestampMs: 400, target: 4, actual: 4, input: 0.4, error: 0, receivedAt: 400 }
    ]);
  });

  it("drops stale samples outside the rolling time window", () => {
    const buffer = new RollingSampleBuffer({
      maxPoints: 10,
      maxAgeMs: 500
    });

    buffer.append({
      sampleTimestampMs: 100,
      target: 1,
      actual: 1,
      input: 0.1,
      error: 0,
      receivedAt: 100
    });
    buffer.append({
      sampleTimestampMs: 450,
      target: 2,
      actual: 2,
      input: 0.2,
      error: 0,
      receivedAt: 450
    });
    buffer.append({
      sampleTimestampMs: 900,
      target: 3,
      actual: 3,
      input: 0.3,
      error: 0,
      receivedAt: 900
    });

    expect(buffer.snapshot(1_000)).toEqual([
      { sampleTimestampMs: 900, target: 3, actual: 3, input: 0.3, error: 0, receivedAt: 900 }
    ]);
  });
});
