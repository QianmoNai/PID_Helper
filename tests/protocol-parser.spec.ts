import { describe, expect, it } from "vitest";
import { FeedbackProtocolParser } from "@main/protocol-parser";
import {
  buildAckFrame,
  buildFloatFrame,
  buildTelemetryFrame,
  FLOAT_FRAME_TAIL
} from "@shared/float-protocol";

describe("FeedbackProtocolParser", () => {
  it("parses telemetry timestamp_ms as uint32 instead of float32", () => {
    const parser = new FeedbackProtocolParser();
    const timestampMs = 16_777_217;

    const result = parser.push(
      buildTelemetryFrame([timestampMs, 11.75, 12.5, 0.375, 0.75, 1.2, 0.35, 0.08]),
      1_710_000_000_000
    );

    expect(result.samples[0]?.sampleTimestampMs).toBe(timestampMs);
    expect(result.stats.validFrames).toBe(1);
  });

  it("parses an 8-channel telemetry frame into one sample", () => {
    const parser = new FeedbackProtocolParser();
    const receivedAt = 1_710_000_000_000;

    const result = parser.push(
      buildTelemetryFrame([1234, 11.75, 12.5, 0.375, 0.75, 1.2, 0.35, 0.08]),
      receivedAt
    );

    expect(result.samples).toEqual([
      {
        sampleTimestampMs: 1234,
        target: 12.5,
        actual: 11.75,
        input: 0.375,
        error: 0.75,
        reportedPid: {
          p: 1.2,
          i: 0.35,
          d: 0.08
        },
        receivedAt
      }
    ]);
    expect(result.acknowledgements).toEqual([]);
    expect(result.stats.validFrames).toBe(1);
    expect(result.stats.anomalyCount).toBe(0);
  });

  it("rejects telemetry frames that are not exactly 8 fields long", () => {
    const parser = new FeedbackProtocolParser();
    const result = parser.push(buildFloatFrame([9.5, 10, 0.25, 0.5]), 1_710_000_123_456);

    expect(result.samples).toEqual([]);
    expect(result.acknowledgements).toEqual([]);
    expect(result.stats.validFrames).toBe(0);
    expect(result.stats.anomalyCount).toBe(1);
  });

  it("keeps back-to-back binary telemetry frames aligned in a continuous byte stream", () => {
    const parser = new FeedbackProtocolParser();
    const stream = Buffer.concat([
      buildTelemetryFrame([2000, 9.5, 10, 0.25, 0.5, 1, 0.2, 0.05]),
      buildTelemetryFrame([2120, 10.25, 11, 0.32, 0.75, 1.05, 0.21, 0.055])
    ]);

    parser.push(stream.subarray(0, 11), 10);
    const result = parser.push(stream.subarray(11), 20);

    expect(result.samples).toEqual([
      {
        sampleTimestampMs: 2000,
        target: 10,
        actual: 9.5,
        input: 0.25,
        error: 0.5,
        reportedPid: {
          p: 1,
          i: 0.2,
          d: 0.05
        },
        receivedAt: 20
      },
      {
        sampleTimestampMs: 2120,
        target: 11,
        actual: 10.25,
        input: 0.32,
        error: 0.75,
        reportedPid: {
          p: 1.05,
          i: 0.21,
          d: 0.055
        },
        receivedAt: 20
      }
    ]);
    expect(result.stats.validFrames).toBe(2);
    expect(result.stats.anomalyCount).toBe(0);
  });

  it("parses binary ACK frames for control commands", () => {
    const parser = new FeedbackProtocolParser();

    const result = parser.push(buildAckFrame("MODE", true, 1, 3), 60);

    expect(result.samples).toEqual([]);
    expect(result.acknowledgements).toEqual([
      {
        kind: "ack",
        command: "MODE",
        ok: true,
        value: 1,
        sequence: 3
      }
    ]);
    expect(result.stats.validFrames).toBe(1);
    expect(result.stats.anomalyCount).toBe(0);
  });

  it("parses binary ACK frames for application mode commands", () => {
    const parser = new FeedbackProtocolParser();

    const result = parser.push(buildAckFrame("APPMODE", true, 1, 4), 60);

    expect(result.samples).toEqual([]);
    expect(result.acknowledgements).toEqual([
      {
        kind: "ack",
        command: "APPMODE",
        ok: true,
        value: 1,
        sequence: 4
      }
    ]);
    expect(result.stats.validFrames).toBe(1);
    expect(result.stats.anomalyCount).toBe(0);
  });

  it("skips image preframes and raw image bytes without corrupting the following telemetry frame", () => {
    const parser = new FeedbackProtocolParser();
    const imagePreFrame = Buffer.alloc(28);
    imagePreFrame.writeInt32LE(7, 0);
    imagePreFrame.writeUInt32LE(6, 4);
    imagePreFrame.writeInt32LE(3, 8);
    imagePreFrame.writeInt32LE(2, 12);
    imagePreFrame.writeInt32LE(1, 16);
    FLOAT_FRAME_TAIL.copy(imagePreFrame, 20);
    FLOAT_FRAME_TAIL.copy(imagePreFrame, 24);

    const rawImage = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x11, 0x22]);
    const telemetry = buildTelemetryFrame([1000, 5, 6, 0.2, 1, 1.1, 0.3, 0.04]);
    const result = parser.push(Buffer.concat([imagePreFrame, rawImage, telemetry]), 80);

    expect(result.samples).toHaveLength(1);
    expect(result.samples[0]?.target).toBe(6);
    expect(result.stats.validFrames).toBe(2);
    expect(result.stats.anomalyCount).toBe(0);
  });

  it("discards leading misaligned bytes before the next valid tail-delimited frame", () => {
    const parser = new FeedbackProtocolParser();
    const telemetry = buildTelemetryFrame([1500, 9.5, 10, 0.25, 0.5, 1.2, 0.35, 0.08]);

    const result = parser.push(Buffer.concat([Buffer.from([0xff, 0xee]), telemetry]), 30);

    expect(result.samples).toHaveLength(1);
    expect(result.stats.discardedBytes).toBe(2);
    expect(result.stats.anomalyCount).toBe(2);
  });

  it("marks incomplete binary data as a truncated frame when flushed", () => {
    const parser = new FeedbackProtocolParser();

    parser.push(buildFloatFrame([1234, 7.5, 8, 0.18, 0.5, 0.9]).subarray(0, 18), 40);
    const stats = parser.flushIncomplete();

    expect(stats.truncatedFrames).toBe(1);
    expect(stats.anomalyCount).toBe(1);
    expect(stats.validFrames).toBe(0);
  });
});
