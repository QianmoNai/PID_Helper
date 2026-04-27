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

const buildNoisyPlateauSamples = (maxTimestamp = 4_200): ParsedSample[] => {
  const deviceStepStartedAt = 1_000;
  const stepOutput = 0.45;
  const finalActual = 14.2;
  const samples: ParsedSample[] = [];

  for (let timestamp = 650; timestamp <= maxTimestamp; timestamp += 80) {
    const elapsed = timestamp - deviceStepStartedAt;
    const baselineNoise = elapsed < 0 ? Math.sin(timestamp / 31) * 0.015 : 0;
    const response =
      elapsed <= 120
        ? 0
        : finalActual * (1 - Math.exp(-(elapsed - 120) / 80));
    const ripple =
      elapsed > 160 ? Math.sin(timestamp / 18) * 0.62 + Math.sin(timestamp / 7) * 0.24 : 0;
    const receiveDelay = timestamp < deviceStepStartedAt ? 400 : 900;

    samples.push({
      sampleTimestampMs: timestamp,
      target: stepOutput,
      actual: Number((response + baselineNoise + ripple).toFixed(3)),
      input: stepOutput,
      error: 0,
      receivedAt: timestamp + receiveDelay
    });
  }

  return samples;
};

const buildFastResponseSamples = (maxTimestamp = 5_200): ParsedSample[] => {
  const deviceStepStartedAt = 1_000;
  const stepOutput = 0.4;
  const processGain = 30;
  const timeConstantMs = 120;
  const samples: ParsedSample[] = [];

  for (let timestamp = 650; timestamp <= maxTimestamp; timestamp += 40) {
    const elapsed = timestamp - deviceStepStartedAt;
    const actual =
      elapsed <= 0
        ? 0
        : processGain * stepOutput * (1 - Math.exp(-elapsed / timeConstantMs));
    const receiveDelay = timestamp < deviceStepStartedAt ? 400 : 900;

    samples.push({
      sampleTimestampMs: timestamp,
      target: 0,
      actual: Number(actual.toFixed(3)),
      input: stepOutput,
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

    const legacyLambdaMs = Math.max(
      result.deadTimeMs * 3,
      result.timeConstantMs * 0.8,
      250
    );
    const legacyKp =
      (result.timeConstantMs + 0.5 * result.deadTimeMs) /
      (result.processGain * (legacyLambdaMs + 0.5 * result.deadTimeMs));
    const legacyTiSeconds = (result.timeConstantMs + 0.5 * result.deadTimeMs) / 1000;

    expect(result.recommendedPid.p).toBeGreaterThan(legacyKp * 0.75);
    expect(result.recommendedPid.p).toBeLessThan(legacyKp * 1.05);
    expect(result.recommendedPid.i).toBeLessThan((legacyKp / legacyTiSeconds) * 0.25);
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

  it("accepts a noisy plateau when the filtered mean has settled", () => {
    const samples = buildNoisyPlateauSamples();
    const stepStartedAt = 1_400;

    const steadyState = detectStepSteadyState({
      samples,
      stepStartedAt
    });
    const estimate = estimatePidFromStepResponse({
      samples,
      stepStartedAt,
      stepOutput: 0.45
    });

    expect(steadyState.steady).toBe(true);
    expect(steadyState.reason).toBe("steady");
    expect(steadyState.observedAmplitude).toBeGreaterThan(12);
    expect(estimate.processGain).toBeGreaterThan(28);
    expect(estimate.processGain).toBeLessThan(35);
    expect(estimate.recommendedPid.p).toBeGreaterThan(0);
  });

  it("keeps fast-response integral conservative while allowing more proportional gain", () => {
    const result = estimatePidFromStepResponse({
      samples: buildFastResponseSamples(),
      stepStartedAt: 1_400,
      stepOutput: 0.4
    });

    expect(result.timeConstantMs).toBeGreaterThanOrEqual(120);
    expect(result.timeConstantMs).toBeLessThan(180);
    expect(result.processGain).toBeGreaterThan(28);
    expect(result.processGain).toBeLessThan(32);
    expect(result.recommendedPid.p).toBeGreaterThan(0.02);
    expect(result.recommendedPid.i).toBeLessThan(0.012);
    expect(result.recommendedPid.i).toBeLessThan(result.recommendedPid.p * 0.5);
  });
});
