import { describe, expect, it } from "vitest";
import {
  buildPureProportionalSearchCandidates,
  buildSpeedLoopDerivativeSearchCandidates,
  buildSpeedLoopIntegralSearchCandidates,
  detectStepSteadyState,
  evaluatePureProportionalResponse,
  evaluateSpeedLoopStageResponse,
  estimatePidFromStepResponse,
  scoreSpeedLoopDerivativeCandidate,
  scoreSpeedLoopIntegralCandidate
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

const buildPureProportionalSamples = (
  steadyActual: number,
  targetSetpoint = 100,
  maxTimestamp = 4_000
): ParsedSample[] => {
  const samples: ParsedSample[] = [];

  for (let timestamp = 0; timestamp <= maxTimestamp; timestamp += 120) {
    const progress = 1 - Math.exp(-timestamp / 550);
    const actual =
      steadyActual * progress +
      (timestamp > 2_400 ? Math.sin(timestamp / 170) * 0.18 : 0);
    const input = 0.25 + progress * 0.22 + Math.sin(timestamp / 260) * 0.006;

    samples.push({
      sampleTimestampMs: timestamp,
      target: targetSetpoint,
      actual: Number(actual.toFixed(3)),
      input: Number(input.toFixed(3)),
      error: Number((targetSetpoint - actual).toFixed(3)),
      receivedAt: timestamp
    });
  }

  return samples;
};

const buildStageSamples = ({
  targetSetpoint = 100,
  steadyActual = 98,
  overshootPeak = 104,
  responseMs = 520,
  ripple = 0.22
}: {
  targetSetpoint?: number;
  steadyActual?: number;
  overshootPeak?: number;
  responseMs?: number;
  ripple?: number;
}): ParsedSample[] => {
  const samples: ParsedSample[] = [];

  for (let timestamp = 0; timestamp <= 4_200; timestamp += 120) {
    const progress = 1 - Math.exp(-timestamp / responseMs);
    const baseActual = steadyActual * progress;
    const bumpWindow =
      timestamp >= 480 && timestamp <= 1_080 ? Math.sin(((timestamp - 480) / 600) * Math.PI) : 0;
    const overshoot = bumpWindow * Math.max(overshootPeak - steadyActual, 0);
    const actual =
      baseActual +
      overshoot +
      (timestamp > 2_400 ? Math.sin(timestamp / 180) * ripple : 0);
    const input = 0.32 + progress * 0.18 + Math.sin(timestamp / 240) * 0.008;

    samples.push({
      sampleTimestampMs: timestamp,
      target: targetSetpoint,
      actual: Number(actual.toFixed(3)),
      input: Number(input.toFixed(3)),
      error: Number((targetSetpoint - actual).toFixed(3)),
      receivedAt: timestamp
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

  it("scores pure P speed-loop trials around the 15% to 20% steady error band", () => {
    const ideal = evaluatePureProportionalResponse({
      samples: buildPureProportionalSamples(82),
      targetSetpoint: 100
    });
    const tooAggressive = evaluatePureProportionalResponse({
      samples: buildPureProportionalSamples(96),
      targetSetpoint: 100
    });
    const tooWeak = evaluatePureProportionalResponse({
      samples: buildPureProportionalSamples(65),
      targetSetpoint: 100
    });

    expect(ideal.steadyErrorPercent).toBeGreaterThan(17);
    expect(ideal.steadyErrorPercent).toBeLessThan(19);
    expect(ideal.score).toBeLessThan(tooAggressive.score);
    expect(ideal.score).toBeLessThan(tooWeak.score);
  });

  it("evaluates staged speed-loop response metrics and candidate sets", () => {
    const metrics = evaluateSpeedLoopStageResponse({
      samples: buildStageSamples({
        steadyActual: 97,
        overshootPeak: 130
      }),
      targetSetpoint: 100
    });
    const iCandidates = buildSpeedLoopIntegralSearchCandidates(1.2);
    const dCandidates = buildSpeedLoopDerivativeSearchCandidates(1.2);

    expect(metrics.steadyErrorPercent).toBeLessThan(4);
    expect(metrics.overshootPercent).toBeGreaterThan(4);
    expect(metrics.settlingTimeMs).toBeGreaterThan(0);
    expect(iCandidates[0]).toBe(0);
    expect(iCandidates.some((candidate) => candidate > 0)).toBe(true);
    expect(dCandidates[0]).toBe(0);
    expect(dCandidates.some((candidate) => candidate > 0)).toBe(true);
  });

  it("prefers lower steady error for I stage and lower overshoot for D stage", () => {
    const iReference = {
      steadyActual: 82,
      steadyError: 18,
      steadyErrorPercent: 18,
      overshootPercent: 0.5,
      actualRipple: 0.3,
      actualRipplePercent: 0.3,
      inputRipple: 0.04,
      settlingTimeMs: 1_600
    };
    const iCandidate = {
      ...iReference,
      steadyActual: 94,
      steadyError: 6,
      steadyErrorPercent: 6,
      overshootPercent: 3,
      settlingTimeMs: 1_250
    };
    const dReference = {
      ...iCandidate,
      overshootPercent: 8,
      actualRipplePercent: 0.45,
      inputRipple: 0.05,
      settlingTimeMs: 1_150
    };
    const dCandidate = {
      ...dReference,
      overshootPercent: 2.2,
      settlingTimeMs: 1_020
    };

    expect(scoreSpeedLoopIntegralCandidate(iCandidate, iReference)).toBeLessThan(
      scoreSpeedLoopIntegralCandidate(iReference, iReference)
    );
    expect(scoreSpeedLoopDerivativeCandidate(dCandidate, dReference)).toBeLessThan(
      scoreSpeedLoopDerivativeCandidate(dReference, dReference)
    );
  });

  it("keeps proportional candidates anchored near the current pure-P seed", () => {
    const candidates = buildPureProportionalSearchCandidates(1.2, 0.08);

    expect(candidates.length).toBeGreaterThan(4);
    expect(candidates[0]).toBeGreaterThanOrEqual(0.08);
    expect(candidates.some((candidate) => candidate > 1.2)).toBe(true);
    expect(candidates.some((candidate) => candidate < 1.2)).toBe(true);
  });
});
