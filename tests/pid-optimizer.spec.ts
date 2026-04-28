import { describe, expect, it } from "vitest";
import {
  assessOptimizationCandidate,
  assessOptimizationPrefilter,
  buildOptimizationTargets,
  calculateOptimizationScore,
  combinePerformanceMetrics,
  detectClosedLoopSettled,
  evaluateClosedLoopResponse,
  generateStagedProportionalCandidates,
  getOptimizationScoreWeights,
  getOptimizationStrategyLabel,
  inspectClosedLoopTracking,
  generatePidCandidates,
  inspectClosedLoopSettling,
  isMeaningfulImprovement,
  listOptimizationStrategies,
  validateOptimizationTarget
} from "@shared/pid-optimizer";
import type { OptimizationConfig, ParsedSample } from "@shared/types";

const buildClosedLoopSamples = (maxTimestamp = 5_000): ParsedSample[] => {
  const deviceStepStartedAt = 1_000;
  const setpoint = 24;
  const baselineValue = 18;
  const samples: ParsedSample[] = [];

  for (let timestamp = 500; timestamp <= maxTimestamp; timestamp += 120) {
    const elapsed = timestamp - deviceStepStartedAt;
    const actual =
      elapsed <= 0
        ? baselineValue
        : setpoint - (setpoint - baselineValue) * Math.exp(-elapsed / 650) + Math.sin(timestamp / 220) * 0.04;
    const input =
      elapsed <= 0
        ? 0.38
        : 0.38 + (0.52 - 0.38) * (1 - Math.exp(-elapsed / 300)) + Math.sin(timestamp / 300) * 0.01;

    samples.push({
      sampleTimestampMs: timestamp,
      target: elapsed <= 0 ? baselineValue : setpoint,
      actual: Number(actual.toFixed(3)),
      input: Number(input.toFixed(3)),
      error: Number((setpoint - actual).toFixed(3)),
      receivedAt: timestamp + 300
    });
  }

  return samples;
};

const buildTrackingSamples = (maxTimestamp = 5_000): ParsedSample[] => {
  const observationStartedAt = 1_000;
  const target = 24;
  const samples: ParsedSample[] = [];

  for (let timestamp = 500; timestamp <= maxTimestamp; timestamp += 120) {
    const elapsed = timestamp - observationStartedAt;
    const actual =
      elapsed <= 0
        ? target + 0.12
        : target + 1.5 * Math.exp(-elapsed / 600) + Math.sin(timestamp / 220) * 0.03;
    const input =
      elapsed <= 0
        ? 0.42
        : 0.42 + 0.05 * Math.exp(-elapsed / 320) + Math.sin(timestamp / 280) * 0.005;

    samples.push({
      sampleTimestampMs: timestamp,
      target,
      actual: Number(actual.toFixed(3)),
      input: Number(input.toFixed(3)),
      error: Number((target - actual).toFixed(3)),
      receivedAt: timestamp + 300
    });
  }

  return samples;
};

describe("pid optimizer", () => {
  it("evaluates a closed-loop response into comparable metrics", () => {
    const metrics = evaluateClosedLoopResponse({
      samples: buildClosedLoopSamples(),
      stepStartedAt: 1_300,
      targetSetpoint: 24
    });

    expect(metrics.score).toBeGreaterThan(0);
    expect(metrics.overshoot).toBeGreaterThanOrEqual(0);
    expect(metrics.settlingTimeMs).toBeGreaterThan(0);
    expect(metrics.steadyError).toBeLessThan(1);
  });

  it("detects when the closed-loop response has settled", () => {
    const settled = detectClosedLoopSettled({
      samples: buildClosedLoopSamples(),
      stepStartedAt: 1_300,
      targetSetpoint: 24
    });

    expect(settled).toBe(true);
  });

  it("reports diagnostic details for a settled closed-loop response", () => {
    const diagnostics = inspectClosedLoopSettling({
      samples: buildClosedLoopSamples(),
      stepStartedAt: 1_300,
      targetSetpoint: 24
    });

    expect(diagnostics.settled).toBe(true);
    expect(diagnostics.reason).toBe("steady");
    expect(diagnostics.maxTailError).toBeLessThanOrEqual(diagnostics.acceptableBand);
  });

  it("detects stable target tracking after a PID change without requiring a new step", () => {
    const diagnostics = inspectClosedLoopTracking({
      samples: buildTrackingSamples(),
      observationStartedAt: 1_300,
      targetSetpoint: 24
    });

    expect(diagnostics.settled).toBe(true);
    expect(diagnostics.reason).toBe("steady");
    expect(diagnostics.maxTailError).toBeLessThanOrEqual(diagnostics.acceptableBand);
  });

  it("generates bounded PID candidates and improvement comparisons", () => {
    const candidates = generatePidCandidates(
      {
        p: 1.2,
        i: 0.35,
        d: 0.08
      },
      0
    );

    expect(candidates).toHaveLength(2);
    expect(candidates[0]?.p).not.toBe(1.2);
    expect(candidates[0]?.i).toBe(0.35);
    expect(isMeaningfulImprovement(10, 9.5)).toBe(true);
    expect(isMeaningfulImprovement(10, 9.9)).toBe(true);
    expect(isMeaningfulImprovement(10, 10)).toBe(false);
  });

  it("keeps integral and derivative terms unchanged while staging proportional candidates", () => {
    const candidates = generateStagedProportionalCandidates(
      {
        p: 1.2,
        i: 0.18,
        d: 0.04
      },
      {
        p: 0.08,
        i: 0.015,
        d: 0.01
      }
    );

    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => candidate.i === 0.18)).toBe(true);
    expect(candidates.every((candidate) => candidate.d === 0.04)).toBe(true);
    expect(candidates.some((candidate) => candidate.p > 1.2)).toBe(true);
    expect(candidates.some((candidate) => candidate.p < 1.2)).toBe(true);
  });

  it("builds three optimization targets around the configured center", () => {
    expect(
      buildOptimizationTargets({
        targetSetpoint: 24,
        maxStepDelta: 6,
        swarmSize: 4,
        maxRounds: 4,
        scoreProfile: "balanced",
        strategy: "staged"
      })
    ).toEqual([18, 24, 30]);
  });

  it("combines performance metrics from multiple test positions using baseline-normalized scores", () => {
    const baselineMetricsList = [
      {
        itae: 1,
        overshoot: 0.2,
        settlingTimeMs: 800,
        steadyError: 0.5,
        controlRipple: 0.1,
        score: 2.4
      },
      {
        itae: 2,
        overshoot: 0.1,
        settlingTimeMs: 1_000,
        steadyError: 0.3,
        controlRipple: 0.2,
        score: 2.8
      },
      {
        itae: 1.5,
        overshoot: 0.3,
        settlingTimeMs: 900,
        steadyError: 0.4,
        controlRipple: 0.15,
        score: 2.6
      }
    ];
    const combined = combinePerformanceMetrics(baselineMetricsList, {
      baselineMetricsList,
      scoreProfile: "balanced"
    });

    expect(combined).toEqual({
      itae: 1.5,
      overshoot: 0.2,
      settlingTimeMs: 900,
      steadyError: 0.4,
      controlRipple: 0.15,
      score: 1
    });
  });

  it("provides different score weights for each optimization profile", () => {
    expect(getOptimizationScoreWeights("balanced")).toEqual({
      itae: 0.45,
      overshoot: 0.2,
      settlingTime: 0.2,
      steadyError: 0.1,
      controlRipple: 0.05
    });
    expect(getOptimizationScoreWeights("conservative").overshoot).toBeGreaterThan(
      getOptimizationScoreWeights("balanced").overshoot
    );
    expect(getOptimizationScoreWeights("actuator-friendly").controlRipple).toBeGreaterThan(
      getOptimizationScoreWeights("balanced").controlRipple
    );
  });

  it("lists staged tuning as the default-friendly optimization strategy", () => {
    expect(listOptimizationStrategies().map((option) => option.value)).toEqual([
      "staged",
      "pso"
    ]);
    expect(getOptimizationStrategyLabel("staged")).toBe("分阶段整定");
  });

  it("lets the score profile bias the normalized score toward different response traits", () => {
    const baseline = {
      itae: 2,
      overshoot: 0.2,
      settlingTimeMs: 1_000,
      steadyError: 0.2,
      controlRipple: 0.4,
      score: 2
    };
    const candidate = {
      itae: 1.6,
      overshoot: 0.18,
      settlingTimeMs: 980,
      steadyError: 0.18,
      controlRipple: 0.55,
      score: 1.8
    };

    expect(calculateOptimizationScore(candidate, baseline, "balanced")).toBeLessThan(1);
    expect(
      calculateOptimizationScore(candidate, baseline, "actuator-friendly")
    ).toBeGreaterThan(calculateOptimizationScore(candidate, baseline, "balanced"));
  });

  it("accepts any score improvement without unsafe overshoot", () => {
    const bestMetrics = {
      itae: 2,
      overshoot: 0.02,
      settlingTimeMs: 1_000,
      steadyError: 0.1,
      controlRipple: 0.12,
      score: 1
    };
    const saferCandidate = {
      itae: 1.99,
      overshoot: 0.03,
      settlingTimeMs: 990,
      steadyError: 0.09,
      controlRipple: 0.13,
      score: 0.99
    };
    const overshootingCandidate = {
      ...saferCandidate,
      overshoot: 0.08,
      score: 0.85
    };

    expect(assessOptimizationCandidate(bestMetrics, saferCandidate).accepted).toBe(
      true
    );
    expect(
      assessOptimizationCandidate(bestMetrics, overshootingCandidate)
    ).toMatchObject({
      accepted: false
    });
  });

  it("uses the prefilter only to reject clearly unsafe candidates", () => {
    const reference = {
      itae: 2,
      overshoot: 0.02,
      settlingTimeMs: 1_000,
      steadyError: 0.1,
      controlRipple: 0.12,
      score: 1
    };
    const neutralCandidate = {
      itae: 2.1,
      overshoot: 0.05,
      settlingTimeMs: 1_050,
      steadyError: 0.12,
      controlRipple: 0.15,
      score: 1.1
    };
    const unsafeCandidate = {
      ...neutralCandidate,
      overshoot: 0.16,
      score: 0.9
    };

    expect(assessOptimizationPrefilter(reference, neutralCandidate).accepted).toBe(
      true
    );
    expect(assessOptimizationPrefilter(reference, unsafeCandidate)).toMatchObject({
      accepted: false
    });
  });

  it("rejects unsafe optimization targets", () => {
    const config: OptimizationConfig = {
      targetSetpoint: 40,
      maxStepDelta: 10,
      swarmSize: 4,
      maxRounds: 6,
      scoreProfile: "balanced",
      strategy: "staged"
    };

    expect(validateOptimizationTarget(18, config)).toBe(
      "当前目标值必须落在测试目标值的正负 10.000 范围内"
    );
  });
});
