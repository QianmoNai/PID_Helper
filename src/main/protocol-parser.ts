import type {
  AckFrameData,
  FeedbackFrameData,
  ParserPushResult,
  ParserStats,
  ParsedSample
} from "@shared/types";
import { checksumForPayload, frameMarkers } from "@main/protocol-frame";

const MAX_BUFFER_BYTES = 8 * 1024;

const createInitialStats = (): ParserStats => ({
  validFrames: 0,
  anomalyCount: 0,
  truncatedFrames: 0,
  discardedBytes: 0
});

const parseFeedbackPayload = (payload: string): FeedbackFrameData | null => {
  const parts = payload.split(",").map((entry) => entry.trim());
  if (parts.length !== 8) {
    return null;
  }

  const [sampleTimestampMs, nowpoint, setpoint, input, error, p, i, d] = parts.map(Number);
  if (
    [sampleTimestampMs, nowpoint, setpoint, input, error, p, i, d].some(
      (value) => !Number.isFinite(value)
    )
  ) {
    return null;
  }

  return {
    kind: "feedback",
    sampleTimestampMs,
    target: setpoint,
    actual: nowpoint,
    input,
    error,
    reportedPid: {
      p,
      i,
      d
    }
  };
};

const parseAckPayload = (payload: string): AckFrameData | null => {
  const parts = payload.split(";");
  if (parts[0] !== "ACK" || parts.length < 2) {
    return null;
  }

  return {
    kind: "ack",
    command: parts[1]
  };
};

export class FeedbackProtocolParser {
  private buffer = Buffer.alloc(0);
  private stats: ParserStats = createInitialStats();

  push(chunk: Buffer, receivedAt = Date.now()): ParserPushResult {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_BUFFER_BYTES) {
      const trimBytes = this.buffer.length - MAX_BUFFER_BYTES;
      this.buffer = this.buffer.subarray(trimBytes);
      this.stats.discardedBytes += trimBytes;
      this.stats.anomalyCount += 1;
    }

    const samples: ParsedSample[] = [];
    const acknowledgements: AckFrameData[] = [];

    while (this.buffer.length > 0) {
      const startIndex = this.buffer.indexOf(frameMarkers.start);
      if (startIndex < 0) {
        this.stats.discardedBytes += this.buffer.length;
        this.stats.anomalyCount += this.buffer.length > 0 ? 1 : 0;
        this.buffer = Buffer.alloc(0);
        break;
      }

      if (startIndex > 0) {
        this.stats.discardedBytes += startIndex;
        this.stats.anomalyCount += 1;
        this.buffer = this.buffer.subarray(startIndex);
      }

      const endIndex = this.buffer.indexOf(frameMarkers.end, 1);
      if (endIndex < 0) {
        break;
      }

      const frameContent = this.buffer.subarray(1, endIndex).toString("utf8");
      this.buffer = this.buffer.subarray(endIndex + 1);
      const separatorIndex = frameContent.lastIndexOf("|");
      if (separatorIndex < 0) {
        this.stats.anomalyCount += 1;
        continue;
      }

      const payload = frameContent.slice(0, separatorIndex);
      const providedChecksum = frameContent.slice(separatorIndex + 1);
      if (checksumForPayload(payload) !== providedChecksum) {
        this.stats.anomalyCount += 1;
        continue;
      }

      const feedback = parseFeedbackPayload(payload);
      if (feedback) {
        this.stats.validFrames += 1;
        samples.push({
          sampleTimestampMs: feedback.sampleTimestampMs,
          target: feedback.target,
          actual: feedback.actual,
          input: feedback.input,
          error: feedback.error,
          reportedPid: feedback.reportedPid,
          receivedAt
        });
        continue;
      }

      const ack = parseAckPayload(payload);
      if (ack) {
        this.stats.validFrames += 1;
        acknowledgements.push(ack);
        continue;
      }

      this.stats.anomalyCount += 1;
    }

    return {
      samples,
      acknowledgements,
      stats: { ...this.stats }
    };
  }

  flushIncomplete(): ParserStats {
    if (this.buffer.length > 0) {
      this.stats.truncatedFrames += 1;
      this.stats.anomalyCount += 1;
      this.buffer = Buffer.alloc(0);
    }
    return { ...this.stats };
  }

  getStats(): ParserStats {
    return { ...this.stats };
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
    this.stats = createInitialStats();
  }
}
