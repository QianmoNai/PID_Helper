import { describe, expect, it } from "vitest";
import { FeedbackProtocolParser } from "@main/protocol-parser";
import { buildProtocolFrame } from "@main/protocol-frame";

describe("FeedbackProtocolParser", () => {
  it("parses a valid feedback frame into one sample", () => {
    const parser = new FeedbackProtocolParser();
    const receivedAt = 1_710_000_000_000;

    const result = parser.push(
      buildProtocolFrame("1234,11.750,12.500,0.375,0.750,1.200,0.350,0.080"),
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

  it("keeps back-to-back frames aligned in a continuous byte stream", () => {
    const parser = new FeedbackProtocolParser();
    const stream = Buffer.concat([
      buildProtocolFrame("2000,9.500,10.000,0.250,0.500,1.000,0.200,0.050"),
      buildProtocolFrame("2120,10.250,11.000,0.320,0.750,1.050,0.210,0.055")
    ]);

    parser.push(stream.subarray(0, 7), 10);
    const result = parser.push(stream.subarray(7), 20);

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

  it("counts malformed frames and discarded leading bytes without emitting samples", () => {
    const parser = new FeedbackProtocolParser();
    const invalidFrame = Buffer.from(
      [
        0x02,
        ...Buffer.from("3000,2.000,1.000,0.125,-1.000,0.800,0.100,0.020|00", "utf8"),
        0x03
      ]
    );

    const result = parser.push(Buffer.concat([Buffer.from("noise"), invalidFrame]), 30);

    expect(result.samples).toEqual([]);
    expect(result.stats.discardedBytes).toBe(5);
    expect(result.stats.anomalyCount).toBe(2);
    expect(result.stats.validFrames).toBe(0);
  });

  it("marks incomplete data as a truncated frame when flushed", () => {
    const parser = new FeedbackProtocolParser();

    parser.push(
      Buffer.from([
        0x02,
        ...Buffer.from("4200,7.500,8.000,0.180,0.500,0.900,0.120,0.030", "utf8")
      ]),
      40
    );
    const stats = parser.flushIncomplete();

    expect(stats.truncatedFrames).toBe(1);
    expect(stats.anomalyCount).toBe(1);
    expect(stats.validFrames).toBe(0);
  });

  it("rejects feedback payloads with the wrong field count", () => {
    const parser = new FeedbackProtocolParser();

    const result = parser.push(
      buildProtocolFrame("11.750,12.500,0.375,0.750,1.200,0.350,0.080"),
      50
    );

    expect(result.samples).toEqual([]);
    expect(result.acknowledgements).toEqual([]);
    expect(result.stats.anomalyCount).toBe(1);
    expect(result.stats.validFrames).toBe(0);
  });

  it("parses generic ACK frames for future control commands", () => {
    const parser = new FeedbackProtocolParser();

    const result = parser.push(buildProtocolFrame("ACK;OPEN"), 60);

    expect(result.samples).toEqual([]);
    expect(result.acknowledgements).toEqual([
      {
        kind: "ack",
        command: "OPEN"
      }
    ]);
    expect(result.stats.validFrames).toBe(1);
    expect(result.stats.anomalyCount).toBe(0);
  });
});
