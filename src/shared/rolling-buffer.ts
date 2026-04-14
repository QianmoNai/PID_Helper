import type { ParsedSample } from "@shared/types";

export interface RollingBufferOptions {
  maxPoints: number;
  maxAgeMs: number;
}

export class RollingSampleBuffer {
  private readonly maxPoints: number;
  private readonly maxAgeMs: number;
  private samples: ParsedSample[] = [];

  constructor(options: RollingBufferOptions) {
    this.maxPoints = options.maxPoints;
    this.maxAgeMs = options.maxAgeMs;
  }

  append(sample: ParsedSample): void {
    this.samples.push(sample);
    this.trim(sample.receivedAt);
  }

  snapshot(now = Date.now()): ParsedSample[] {
    this.trim(now);
    return [...this.samples];
  }

  clear(): void {
    this.samples = [];
  }

  size(): number {
    return this.samples.length;
  }

  private trim(referenceTime: number): void {
    const minTime = referenceTime - this.maxAgeMs;
    let firstValidIndex = 0;

    while (
      firstValidIndex < this.samples.length &&
      this.samples[firstValidIndex].receivedAt < minTime
    ) {
      firstValidIndex += 1;
    }

    if (firstValidIndex > 0) {
      this.samples = this.samples.slice(firstValidIndex);
    }

    if (this.samples.length > this.maxPoints) {
      this.samples = this.samples.slice(this.samples.length - this.maxPoints);
    }
  }
}
