import { describe, expect, it } from "vitest";
import { FeedbackProtocolParser } from "@main/protocol-parser";
import { buildProtocolFrame } from "@main/protocol-frame";

describe("FeedbackProtocolParser", () => {
  it("parses a valid feedback frame into one sample", () => {
    const parser = new FeedbackProtocolParser();
    const receivedAt = 1_710_000_000_000;

    const result = parser.push(
      buildProtocolFrame("FB;T=12.500;A=11.750"),
      receivedAt
    );

    expect(result.samples).toEqual([
      {
        target: 12.5,
        actual: 11.75,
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
      buildProtocolFrame("FB;T=10.000;A=9.500"),
      buildProtocolFrame("FB;T=11.000;A=10.250")
    ]);

    parser.push(stream.subarray(0, 7), 10);
    const result = parser.push(stream.subarray(7), 20);

    expect(result.samples).toEqual([
      {
        target: 10,
        actual: 9.5,
        receivedAt: 20
      },
      {
        target: 11,
        actual: 10.25,
        receivedAt: 20
      }
    ]);
    expect(result.stats.validFrames).toBe(2);
    expect(result.stats.anomalyCount).toBe(0);
  });

  it("counts malformed frames and discarded leading bytes without emitting samples", () => {
    const parser = new FeedbackProtocolParser();
    const invalidFrame = Buffer.from(
      [0x02, ...Buffer.from("FB;T=1.000;A=2.000|00", "utf8"), 0x03]
    );

    const result = parser.push(Buffer.concat([Buffer.from("noise"), invalidFrame]), 30);

    expect(result.samples).toEqual([]);
    expect(result.stats.discardedBytes).toBe(5);
    expect(result.stats.anomalyCount).toBe(2);
    expect(result.stats.validFrames).toBe(0);
  });

  it("marks incomplete data as a truncated frame when flushed", () => {
    const parser = new FeedbackProtocolParser();

    parser.push(Buffer.from([0x02, ...Buffer.from("FB;T=8.000;A=7.500", "utf8")]), 40);
    const stats = parser.flushIncomplete();

    expect(stats.truncatedFrames).toBe(1);
    expect(stats.anomalyCount).toBe(1);
    expect(stats.validFrames).toBe(0);
  });
});
