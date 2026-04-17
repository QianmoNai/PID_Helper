import { describe, expect, it } from "vitest";
import {
  detectStepSteadyState,
  estimatePidFromStepResponse
} from "@shared/pid-identification";
import type { ParsedSample } from "@shared/types";

const buildStepSamples = (maxTimestamp = 4_800): ParsedSample[] => {
  const deviceStepStartedAt = 1_000;
  const stepOutput = 0.24;
  const processGain = 48;
  const deadTimeMs = 220;
  const timeConstantMs = 900;
  const samples: ParsedSample[] = [];

  for (let timestamp = 650; timestamp <= maxTimestamp; timestamp += 120) {
    const elapsed = timestamp - deviceStepStartedAt;
    const actual =
      elapsed <= deadTimeMs
        ? 0
        : processGain * stepOutput * (1 - Math.exp(-(elapsed - deadTimeMs) / timeConstantMs));
    const receiveDelay = timestamp < deviceStepStartedAt ? 400 : 900;
    const ripple = elapsed > 0 ? Math.sin(timestamp / 250) * 0.018 : 0;

    samples.push({
      sampleTimestampMs: timestamp,
      target: 0,
      actual: Number((actual + ripple).toFixed(3)),
      input: stepOutput * 40,
      error: 0,
      receivedAt: timestamp + receiveDelay
    });
  }

  return samples;
};

describe("pid identification", () => {
  it("prefers device timestamps when estimating a step response", () => {
    const stepStartedAt = 1_400;
    const stepOutput = 0.24;
    const samples = buildStepSamples();

    const result = estimatePidFromStepResponse({
      samples,
      stepStartedAt,
      stepOutput
    });

    expect(result.processGain).toBeGreaterThan(40);
    expect(result.processGain).toBeLessThan(55);
    expect(result.deadTimeMs).toBeGreaterThan(100);
    expect(result.deadTimeMs).toBeLessThan(350);
    expect(result.timeConstantMs).toBeGreaterThan(500);
    expect(result.timeConstantMs).toBeLessThan(1_300);
    expect(result.recommendedPid.p).toBeGreaterThan(0);
    expect(result.recommendedPid.i).toBeGreaterThan(0);
    expect(result.recommendedPid.d).toBeGreaterThanOrEqual(0);
  });

  it("detects when the step response has reached a basic steady state", () => {
    const result = detectStepSteadyState({
      samples: buildStepSamples(),
      stepStartedAt: 1_400
    });

    expect(result.steady).toBe(true);
    expect(result.reason).toBe("steady");
    expect(result.elapsedMs).toBeGreaterThan(2_500);
  });

  it("does not report steady state while the response is still rising", () => {
    const result = detectStepSteadyState({
      samples: buildStepSamples(2_100),
      stepStartedAt: 1_400
    });

    expect(result.steady).toBe(false);
    expect(result.reason === "warming-up" || result.reason === "still-drifting").toBe(true);
  });
});
