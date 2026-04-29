import { describe, expect, it } from "vitest";
import {
  assessOptimizationCandidate,
  assessOptimizationPrefilter,
  buildStagedTuningRatios,
  buildOptimizationTargets,
  calculateOptimizationScore,
  combinePerformanceMetrics,
  detectClosedLoopSettled,
  DEFAULT_MICRO_ADJUSTMENT_PERCENT,
  DEFAULT_STAGED_TUNING_PERCENTAGES,
  DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS,
  expandStagedTuningPercentages,
  evaluateClosedLoopResponse,
  generateStagedMicroAdjustmentCandidates,
  generateStagedDerivativeCandidates,
  generateStagedIntegralCandidates,
  generateStagedProportionalCandidates,
  getOptimizationScoreWeights,
  getOptimizationStrategyLabel,
  inspectClosedLoopTracking,
  generatePidCandidates,
  inspectClosedLoopSettling,
  isMeaningfulImprovement,
  listOptimizationStrategies,
  normalizeCustomOptimizationScoreWeights,
  rebalanceCustomOptimizationScoreWeights,
  sanitizeMicroAdjustmentPercent,
  sanitizeStagedTuningPercentages,
  validateOptimizationTarget
} from "@shared/pid-optimizer";
import type {
  OptimizationConfig,
  OptimizationScoreWeights,
  ParsedSample
} from "@shared/types";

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

const sumScoreWeights = (weights: OptimizationScoreWeights): number =>
  weights.itae +
  weights.overshoot +
  weights.settlingTime +
  weights.steadyError +
  weights.controlRipple;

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
    expect(candidates).toHaveLength(6);
    expect(candidates.every((candidate) => candidate.i === 0.18)).toBe(true);
    expect(candidates.every((candidate) => candidate.d === 0.04)).toBe(true);
    expect(candidates.some((candidate) => candidate.p > 1.2)).toBe(true);
    expect(candidates.some((candidate) => candidate.p < 1.2)).toBe(true);
    expect(candidates.map((candidate) => candidate.p)).toEqual([
      0.96,
      1.02,
      1.08,
      1.32,
      1.38,
      1.44
    ]);
  });

  it("preserves small integral and derivative values while staging proportional candidates", () => {
    const candidates = generateStagedProportionalCandidates({
      p: 0.125685,
      i: 0.0003969,
      d: 0.00002646
    });

    expect(candidates).toHaveLength(6);
    expect(candidates.every((candidate) => candidate.i === 0.0003969)).toBe(true);
    expect(candidates.every((candidate) => candidate.d === 0.00002646)).toBe(true);
  });

  it("builds six staged integral candidates around a safe integral base", () => {
    const candidates = generateStagedIntegralCandidates(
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

    expect(candidates).toHaveLength(6);
    expect(candidates.every((candidate) => candidate.p === 1.2)).toBe(true);
    expect(candidates.every((candidate) => candidate.d === 0.04)).toBe(true);
    expect(candidates.map((candidate) => candidate.i)).toEqual([
      0.144,
      0.153,
      0.162,
      0.198,
      0.207,
      0.216
    ]);
  });

  it("builds non-zero staged integral candidates when the current integral is zero", () => {
    const candidates = generateStagedIntegralCandidates({
      p: 0.2,
      i: 0,
      d: 0.002
    });

    expect(candidates).toHaveLength(6);
    expect(candidates.every((candidate) => candidate.i > 0)).toBe(true);
    expect(candidates.map((candidate) => candidate.i)).toEqual([
      0.004,
      0.00425,
      0.0045,
      0.0055,
      0.00575,
      0.006
    ]);
  });

  it("builds six staged derivative candidates around a safe derivative base", () => {
    const candidates = generateStagedDerivativeCandidates(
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

    expect(candidates).toHaveLength(6);
    expect(candidates.every((candidate) => candidate.p === 1.2)).toBe(true);
    expect(candidates.every((candidate) => candidate.i === 0.18)).toBe(true);
    expect(candidates.map((candidate) => candidate.d)).toEqual([
      0.032,
      0.034,
      0.036,
      0.044,
      0.046,
      0.048
    ]);
  });

  it("builds non-zero staged derivative candidates when the current derivative is zero", () => {
    const candidates = generateStagedDerivativeCandidates({
      p: 0.2,
      i: 0.004,
      d: 0
    });

    expect(candidates).toHaveLength(6);
    expect(candidates.every((candidate) => candidate.d > 0)).toBe(true);
    expect(candidates.map((candidate) => candidate.d)).toEqual([
      0.0016,
      0.0017,
      0.0018,
      0.0022,
      0.0023,
      0.0024
    ]);
  });

  it("expands three staged tuning percentages into six ordered ratios", () => {
    expect(expandStagedTuningPercentages([10, 15, 20])).toEqual([
      -20,
      -15,
      -10,
      10,
      15,
      20
    ]);
    expect(buildStagedTuningRatios([5, 12.5, 25])).toEqual([
      0.75,
      0.875,
      0.95,
      1.05,
      1.125,
      1.25
    ]);
  });

  it("uses custom staged tuning percentages for proportional candidates", () => {
    const candidates = generateStagedProportionalCandidates(
      {
        p: 2,
        i: 0.18,
        d: 0.04
      },
      {
        p: 0,
        i: 0,
        d: 0
      },
      buildStagedTuningRatios([5, 12.5, 25])
    );

    expect(candidates).toHaveLength(6);
    expect(candidates.map((candidate) => candidate.p)).toEqual([
      1.5,
      1.75,
      1.9,
      2.1,
      2.25,
      2.5
    ]);
    expect(candidates.every((candidate) => candidate.i === 0.18)).toBe(true);
    expect(candidates.every((candidate) => candidate.d === 0.04)).toBe(true);
  });

  it("sanitizes staged tuning percentages and micro adjustment percent", () => {
    expect(
      sanitizeStagedTuningPercentages({
        p: [Number.NaN, -5, 120],
        i: [7],
        d: undefined
      })
    ).toEqual({
      p: [10, 0, 100],
      i: [7, 15, 20],
      d: [10, 15, 20]
    });
    expect(sanitizeMicroAdjustmentPercent(Number.NaN)).toBe(5);
    expect(sanitizeMicroAdjustmentPercent(-1)).toBe(0);
    expect(sanitizeMicroAdjustmentPercent(55)).toBe(50);
  });

  it("builds staged micro-adjustment candidates from a custom percentage", () => {
    const defaultCandidates = generateStagedMicroAdjustmentCandidates({
      p: 2,
      i: 0.2,
      d: 0.04
    });
    const customCandidates = generateStagedMicroAdjustmentCandidates(
      {
        p: 2,
        i: 0.2,
        d: 0.04
      },
      {
        p: 0,
        i: 0,
        d: 0
      },
      12.5
    );

    expect(defaultCandidates.map((candidate) => candidate.p)).toEqual([
      1.9,
      2.1,
      2,
      2,
      2,
      2
    ]);
    expect(customCandidates).toHaveLength(6);
    expect(customCandidates[0]?.p).toBe(1.75);
    expect(customCandidates[1]?.p).toBe(2.25);
    expect(customCandidates[2]?.i).toBe(0.175);
    expect(customCandidates[3]?.i).toBe(0.225);
    expect(customCandidates[4]?.d).toBe(0.035);
    expect(customCandidates[5]?.d).toBe(0.045);
  });

  it("builds three optimization targets around the configured center", () => {
    expect(
      buildOptimizationTargets({
        targetSetpoint: 24,
        maxStepDelta: 6,
        swarmSize: 4,
        maxRounds: 4,
        scoreProfile: "balanced",
        strategy: "staged",
        advancedOptionsVisible: false,
        customScoreWeights: {
          itae: 35,
          overshoot: 30,
          settlingTime: 15,
          steadyError: 10,
          controlRipple: 10
        },
        stagedTuningPercentages: DEFAULT_STAGED_TUNING_PERCENTAGES,
        microAdjustmentPercent: DEFAULT_MICRO_ADJUSTMENT_PERCENT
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

  it("normalizes custom score weights and falls back when they are zero", () => {
    expect(DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS).toEqual({
      itae: 20,
      overshoot: 20,
      settlingTime: 20,
      steadyError: 20,
      controlRipple: 20
    });

    expect(
      getOptimizationScoreWeights("custom", {
        itae: 35,
        overshoot: 30,
        settlingTime: 15,
        steadyError: 10,
        controlRipple: 10
      })
    ).toEqual(getOptimizationScoreWeights("conservative"));
    expect(
      getOptimizationScoreWeights("custom", {
        itae: 70,
        overshoot: 30,
        settlingTime: 0,
        steadyError: 0,
        controlRipple: 0
      })
    ).toEqual({
      itae: 0.7,
      overshoot: 0.3,
      settlingTime: 0,
      steadyError: 0,
      controlRipple: 0
    });
    expect(
      getOptimizationScoreWeights("custom", {
        itae: 0,
        overshoot: 0,
        settlingTime: 0,
        steadyError: 0,
        controlRipple: 0
      })
    ).toEqual(getOptimizationScoreWeights("conservative"));
  });

  it("rebalances custom score weights in equal shares while keeping 100 percent total", () => {
    const increasedItae = rebalanceCustomOptimizationScoreWeights(
      DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS,
      "itae",
      45
    );

    expect(increasedItae).toEqual({
      itae: 45,
      overshoot: 13.75,
      settlingTime: 13.75,
      steadyError: 13.75,
      controlRipple: 13.75
    });
    expect(sumScoreWeights(increasedItae)).toBeCloseTo(100, 6);

    const decreasedOvershoot = rebalanceCustomOptimizationScoreWeights(
      DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS,
      "overshoot",
      10
    );

    expect(decreasedOvershoot).toEqual({
      itae: 22.5,
      overshoot: 10,
      settlingTime: 22.5,
      steadyError: 22.5,
      controlRipple: 22.5
    });
    expect(sumScoreWeights(decreasedOvershoot)).toBeCloseTo(100, 6);
  });

  it("locks custom score weights at boundaries and redistributes the remainder", () => {
    const weights = rebalanceCustomOptimizationScoreWeights(
      {
        itae: 20,
        overshoot: 1,
        settlingTime: 1,
        steadyError: 1,
        controlRipple: 77
      },
      "itae",
      99
    );

    expect(weights).toEqual({
      itae: 99,
      overshoot: 0,
      settlingTime: 0,
      steadyError: 0,
      controlRipple: 1
    });
    expect(sumScoreWeights(weights)).toBeCloseTo(100, 6);
  });

  it("normalizes persisted custom score percentages before using them", () => {
    expect(
      normalizeCustomOptimizationScoreWeights({
        itae: 7,
        overshoot: 3,
        settlingTime: 0,
        steadyError: 0,
        controlRipple: 0
      })
    ).toEqual({
      itae: 70,
      overshoot: 30,
      settlingTime: 0,
      steadyError: 0,
      controlRipple: 0
    });

    expect(
      normalizeCustomOptimizationScoreWeights({
        itae: 0,
        overshoot: 0,
        settlingTime: 0,
        steadyError: 0,
        controlRipple: 0
      })
    ).toEqual(DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS);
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
    expect(
      calculateOptimizationScore(candidate, baseline, "custom", {
        itae: 35,
        overshoot: 30,
        settlingTime: 15,
        steadyError: 10,
        controlRipple: 10
      })
    ).toBe(calculateOptimizationScore(candidate, baseline, "conservative"));
  });

  it("uses custom score weights when combining performance metrics", () => {
    const baseline = {
      itae: 1,
      overshoot: 0.1,
      settlingTimeMs: 1_000,
      steadyError: 0.1,
      controlRipple: 0.5,
      score: 1
    };
    const candidate = {
      itae: 1.2,
      overshoot: 0.1,
      settlingTimeMs: 1_000,
      steadyError: 0.1,
      controlRipple: 0.1,
      score: 1
    };

    const rippleFocused = combinePerformanceMetrics([candidate], {
      baselineMetricsList: [baseline],
      scoreProfile: "custom",
      customScoreWeights: {
        itae: 0,
        overshoot: 0,
        settlingTime: 0,
        steadyError: 0,
        controlRipple: 100
      }
    });
    const itaeFocused = combinePerformanceMetrics([candidate], {
      baselineMetricsList: [baseline],
      scoreProfile: "custom",
      customScoreWeights: {
        itae: 100,
        overshoot: 0,
        settlingTime: 0,
        steadyError: 0,
        controlRipple: 0
      }
    });

    expect(rippleFocused.score).toBeLessThan(itaeFocused.score);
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
      strategy: "staged",
      advancedOptionsVisible: false,
      customScoreWeights: {
        itae: 35,
        overshoot: 30,
        settlingTime: 15,
        steadyError: 10,
        controlRipple: 10
      },
      stagedTuningPercentages: DEFAULT_STAGED_TUNING_PERCENTAGES,
      microAdjustmentPercent: DEFAULT_MICRO_ADJUSTMENT_PERCENT
    };

    expect(validateOptimizationTarget(18, config)).toBe(
      "当前目标值必须落在测试目标值的正负 10.000 范围内"
    );
  });

  it("validates PSO-only fields only when the PSO strategy is selected", () => {
    const config: OptimizationConfig = {
      targetSetpoint: 24,
      maxStepDelta: 10,
      swarmSize: 1,
      maxRounds: 0,
      scoreProfile: "balanced",
      strategy: "staged",
      advancedOptionsVisible: false,
      customScoreWeights: DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS,
      stagedTuningPercentages: DEFAULT_STAGED_TUNING_PERCENTAGES,
      microAdjustmentPercent: DEFAULT_MICRO_ADJUSTMENT_PERCENT
    };

    expect(validateOptimizationTarget(24, config)).toBeNull();
    expect(validateOptimizationTarget(24, { ...config, strategy: "pso" })).toBe(
      "粒子数量至少为 2"
    );
    expect(
      validateOptimizationTarget(24, {
        ...config,
        strategy: "pso",
        swarmSize: 2
      })
    ).toBe("最大迭代数至少为 1");
  });
});
