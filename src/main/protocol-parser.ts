import type { AckFrameData, ParserPushResult, ParserStats, ParsedSample } from "@shared/types";
import {
  FLOAT_FRAME_TAIL,
  FLOAT_PROTOCOL_IMAGE_PREFRAME_BYTES,
  parseAckFrame,
  parseImagePrefFrame,
  parseTelemetryFrame
} from "@shared/float-protocol";

const MAX_BUFFER_BYTES = 64 * 1024;
const MIN_BINARY_FRAME_BYTES = 4 * 4 + FLOAT_FRAME_TAIL.length;
const IMAGE_PREFRAME_PAYLOAD_BYTES = 5 * 4;

const createInitialStats = (): ParserStats => ({
  validFrames: 0,
  anomalyCount: 0,
  truncatedFrames: 0,
  discardedBytes: 0
});

export type ParsedRxFrame =
  | {
      kind: "feedback";
      buffer: Buffer;
      sample: ParsedSample;
    }
  | {
      kind: "ack";
      buffer: Buffer;
      acknowledgement: AckFrameData;
    };

export interface DetailedParserPushResult extends ParserPushResult {
  parsedFrames: ParsedRxFrame[];
}

export class FeedbackProtocolParser {
  private buffer = Buffer.alloc(0);
  private stats: ParserStats = createInitialStats();
  private pendingImageBytes = 0;

  push(chunk: Buffer, receivedAt = Date.now()): DetailedParserPushResult {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.pendingImageBytes === 0 && this.buffer.length > MAX_BUFFER_BYTES) {
      const trimBytes = this.buffer.length - MAX_BUFFER_BYTES;
      this.buffer = this.buffer.subarray(trimBytes);
      this.stats.discardedBytes += trimBytes;
      this.stats.anomalyCount += 1;
    }

    const samples: ParsedSample[] = [];
    const acknowledgements: AckFrameData[] = [];
    const parsedFrames: ParsedRxFrame[] = [];

    while (this.buffer.length > 0) {
      if (this.pendingImageBytes > 0) {
        const consumedBytes = Math.min(this.pendingImageBytes, this.buffer.length);
        this.pendingImageBytes -= consumedBytes;
        this.buffer = this.buffer.subarray(consumedBytes);

        if (this.pendingImageBytes === 0) {
          this.stats.validFrames += 1;
        }
        continue;
      }

      if (this.buffer.length < FLOAT_FRAME_TAIL.length) {
        break;
      }

      const tailIndex = this.buffer.indexOf(FLOAT_FRAME_TAIL);
      if (tailIndex < 0) {
        break;
      }

      if (tailIndex % 4 !== 0) {
        this.discardLeadingBytes(1);
        continue;
      }

      if (tailIndex === IMAGE_PREFRAME_PAYLOAD_BYTES) {
        if (this.buffer.length < FLOAT_PROTOCOL_IMAGE_PREFRAME_BYTES) {
          break;
        }

        const secondTailStart = IMAGE_PREFRAME_PAYLOAD_BYTES + FLOAT_FRAME_TAIL.length;
        if (
          this.buffer.subarray(secondTailStart, secondTailStart + FLOAT_FRAME_TAIL.length).equals(
            FLOAT_FRAME_TAIL
          )
        ) {
          const imagePrefFrame = parseImagePrefFrame(this.buffer.subarray(0, IMAGE_PREFRAME_PAYLOAD_BYTES));
          this.buffer = this.buffer.subarray(FLOAT_PROTOCOL_IMAGE_PREFRAME_BYTES);

          if (!imagePrefFrame || imagePrefFrame.imageSize < 0) {
            this.stats.anomalyCount += 1;
            continue;
          }

          if (imagePrefFrame.imageSize === 0) {
            this.stats.validFrames += 1;
            continue;
          }

          this.pendingImageBytes = imagePrefFrame.imageSize;
          continue;
        }
      }

      if (tailIndex < MIN_BINARY_FRAME_BYTES - FLOAT_FRAME_TAIL.length) {
        this.discardLeadingBytes(1);
        continue;
      }

      const fullFrame = Buffer.from(this.buffer.subarray(0, tailIndex + FLOAT_FRAME_TAIL.length));
      const framePayload = fullFrame.subarray(0, tailIndex);
      this.buffer = this.buffer.subarray(tailIndex + FLOAT_FRAME_TAIL.length);

      const acknowledgement = parseAckFrame(framePayload);
      if (acknowledgement) {
        this.stats.validFrames += 1;
        acknowledgements.push(acknowledgement);
        parsedFrames.push({
          kind: "ack",
          buffer: fullFrame,
          acknowledgement
        });
        continue;
      }

      const sample = parseTelemetryFrame(framePayload, receivedAt);
      if (sample) {
        this.stats.validFrames += 1;
        samples.push(sample);
        parsedFrames.push({
          kind: "feedback",
          buffer: fullFrame,
          sample
        });
        continue;
      }

      this.stats.anomalyCount += 1;
    }

    return {
      samples,
      acknowledgements,
      parsedFrames,
      stats: { ...this.stats }
    };
  }

  flushIncomplete(): ParserStats {
    if (this.pendingImageBytes > 0 || this.buffer.length > 0) {
      this.stats.truncatedFrames += 1;
      this.stats.anomalyCount += 1;
      this.pendingImageBytes = 0;
      this.buffer = Buffer.alloc(0);
    }
    return { ...this.stats };
  }

  getStats(): ParserStats {
    return { ...this.stats };
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
    this.pendingImageBytes = 0;
    this.stats = createInitialStats();
  }

  private discardLeadingBytes(count: number): void {
    this.buffer = this.buffer.subarray(count);
    this.stats.discardedBytes += count;
    this.stats.anomalyCount += 1;
  }
}
