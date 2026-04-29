import type {
  OptimizationConfig,
  OptimizationScoreProfile,
  OptimizationScoreWeights,
  OptimizationStagedTuningPercentages,
  OptimizationStrategy,
  ParsedSample,
  PerformanceMetrics,
  StepResponseMetrics,
  PidValues
} from "@shared/types";

interface TimeDomain {
  stepStartedAt: number;
  getSampleTime(sample: ParsedSample): number;
}

interface ClosedLoopInput {
  samples: ParsedSample[];
  stepStartedAt: number;
  targetSetpoint: number;
  baselineDurationMs?: number;
  tailDurationMs?: number;
}

interface ClosedLoopTrackingInput {
  samples: ParsedSample[];
  observationStartedAt: number;
  targetSetpoint: number;
  tailDurationMs?: number;
  warmupMs?: number;
}

interface CombineMetricsOptions {
  baselineMetricsList?: PerformanceMetrics[];
  scoreProfile?: OptimizationScoreProfile;
  customScoreWeights?: OptimizationScoreWeights;
}

export interface OptimizationAcceptanceResult {
  accepted: boolean;
  reason: string;
}

export interface ClosedLoopSettledDiagnostics {
  settled: boolean;
  reason:
    | "steady"
    | "not-enough-baseline"
    | "not-enough-post-step"
    | "too-small-step"
    | "warming-up"
    | "not-enough-tail-samples"
    | "error-out-of-band"
    | "input-ripple-too-large";
  baselineSampleCount: number;
  postStepSampleCount: number;
  tailSampleCount: number;
  elapsedMs: number;
  baselineValue: number;
  stepAmplitude: number;
  acceptableBand: number;
  maxTailError: number;
  inputRipple: number;
  inputRippleLimit: number;
}

export interface ClosedLoopTrackingDiagnostics {
  settled: boolean;
  reason:
    | "steady"
    | "not-enough-post-step"
    | "warming-up"
    | "not-enough-tail-samples"
    | "error-out-of-band"
    | "input-ripple-too-large";
  postStepSampleCount: number;
  tailSampleCount: number;
  elapsedMs: number;
  acceptableBand: number;
  maxTailError: number;
  inputRipple: number;
  inputRippleLimit: number;
}

const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const conservativeScoreWeights: OptimizationScoreWeights = {
  itae: 0.35,
  overshoot: 0.3,
  settlingTime: 0.15,
  steadyError: 0.1,
  controlRipple: 0.1
};

export const DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS: OptimizationScoreWeights = {
  itae: 20,
  overshoot: 20,
  settlingTime: 20,
  steadyError: 20,
  controlRipple: 20
};

export const OPTIMIZATION_SCORE_WEIGHT_FIELDS: Array<keyof OptimizationScoreWeights> = [
  "itae",
  "overshoot",
  "settlingTime",
  "steadyError",
  "controlRipple"
];

const SCORE_WEIGHT_PERCENT_TOTAL = 100;
const SCORE_WEIGHT_EPSILON = 0.000001;

export const STAGED_TUNING_PERCENTAGE_COUNT = 3;
export const STAGED_TUNING_PERCENTAGE_MIN = 0;
export const STAGED_TUNING_PERCENTAGE_MAX = 100;
export const MICRO_ADJUSTMENT_PERCENT_MIN = 0;
export const MICRO_ADJUSTMENT_PERCENT_MAX = 50;
export const DEFAULT_STAGED_TUNING_PERCENTAGES: OptimizationStagedTuningPercentages = {
  p: [10, 15, 20],
  i: [10, 15, 20],
  d: [10, 15, 20]
};
export const DEFAULT_MICRO_ADJUSTMENT_PERCENT = 5;

const clampScoreWeightPercent = (value: number): number =>
  clamp(Number.isFinite(value) ? value : 0, 0, SCORE_WEIGHT_PERCENT_TOTAL);

const roundScoreWeightPercent = (value: number): number =>
  Number(value.toFixed(3));

const sumScoreWeights = (weights: OptimizationScoreWeights): number =>
  OPTIMIZATION_SCORE_WEIGHT_FIELDS.reduce((sum, field) => sum + weights[field], 0);

const correctScoreWeightTotal = (
  weights: OptimizationScoreWeights,
  lockedField?: keyof OptimizationScoreWeights
): OptimizationScoreWeights => {
  const corrected = { ...weights };
  const total = sumScoreWeights(corrected);
  const residual = roundScoreWeightPercent(SCORE_WEIGHT_PERCENT_TOTAL - total);

  if (Math.abs(residual) <= SCORE_WEIGHT_EPSILON) {
    return corrected;
  }

  const targetField =
    OPTIMIZATION_SCORE_WEIGHT_FIELDS.find((field) => {
      if (field === lockedField) {
        return false;
      }
      return residual > 0
        ? corrected[field] < SCORE_WEIGHT_PERCENT_TOTAL
        : corrected[field] > 0;
    }) ?? lockedField ?? "itae";

  corrected[targetField] = roundScoreWeightPercent(
    clampScoreWeightPercent(corrected[targetField] + residual)
  );

  return corrected;
};

export const normalizeCustomOptimizationScoreWeights = (
  weights?: Partial<OptimizationScoreWeights>
): OptimizationScoreWeights => {
  const sanitized = {
    itae: clampScoreWeightPercent(weights?.itae ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS.itae),
    overshoot: clampScoreWeightPercent(
      weights?.overshoot ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS.overshoot
    ),
    settlingTime: clampScoreWeightPercent(
      weights?.settlingTime ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS.settlingTime
    ),
    steadyError: clampScoreWeightPercent(
      weights?.steadyError ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS.steadyError
    ),
    controlRipple: clampScoreWeightPercent(
      weights?.controlRipple ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS.controlRipple
    )
  };
  const total = sumScoreWeights(sanitized);

  if (total <= SCORE_WEIGHT_EPSILON) {
    return { ...DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS };
  }

  const normalized = {
    itae: roundScoreWeightPercent((sanitized.itae / total) * SCORE_WEIGHT_PERCENT_TOTAL),
    overshoot: roundScoreWeightPercent(
      (sanitized.overshoot / total) * SCORE_WEIGHT_PERCENT_TOTAL
    ),
    settlingTime: roundScoreWeightPercent(
      (sanitized.settlingTime / total) * SCORE_WEIGHT_PERCENT_TOTAL
    ),
    steadyError: roundScoreWeightPercent(
      (sanitized.steadyError / total) * SCORE_WEIGHT_PERCENT_TOTAL
    ),
    controlRipple: roundScoreWeightPercent(
      (sanitized.controlRipple / total) * SCORE_WEIGHT_PERCENT_TOTAL
    )
  };

  return correctScoreWeightTotal(normalized);
};

export const rebalanceCustomOptimizationScoreWeights = (
  weights: OptimizationScoreWeights,
  changedField: keyof OptimizationScoreWeights,
  changedValue: number
): OptimizationScoreWeights => {
  const normalized = normalizeCustomOptimizationScoreWeights(weights);
  const nextChangedValue = roundScoreWeightPercent(
    clampScoreWeightPercent(changedValue)
  );
  const nextWeights = {
    ...normalized,
    [changedField]: nextChangedValue
  };
  const otherFields = OPTIMIZATION_SCORE_WEIGHT_FIELDS.filter(
    (field) => field !== changedField
  );
  const targetOtherTotal = SCORE_WEIGHT_PERCENT_TOTAL - nextChangedValue;
  const result: OptimizationScoreWeights = { ...nextWeights };
  const activeFields = [...otherFields];
  let lockedTotal = 0;

  while (activeFields.length > 0) {
    const activeBaseTotal = activeFields.reduce(
      (sum, field) => sum + normalized[field],
      0
    );
    const deltaPerField =
      (targetOtherTotal - lockedTotal - activeBaseTotal) / activeFields.length;
    const clampedFields: Array<keyof OptimizationScoreWeights> = [];

    activeFields.forEach((field) => {
      const nextValue = normalized[field] + deltaPerField;
      if (nextValue < 0) {
        result[field] = 0;
        lockedTotal += result[field];
        clampedFields.push(field);
        return;
      }
      if (nextValue > SCORE_WEIGHT_PERCENT_TOTAL) {
        result[field] = SCORE_WEIGHT_PERCENT_TOTAL;
        lockedTotal += result[field];
        clampedFields.push(field);
        return;
      }
      result[field] = nextValue;
    });

    if (clampedFields.length === 0) {
      break;
    }

    clampedFields.forEach((field) => {
      const index = activeFields.indexOf(field);
      if (index >= 0) {
        activeFields.splice(index, 1);
      }
    });
  }

  const rounded = OPTIMIZATION_SCORE_WEIGHT_FIELDS.reduce(
    (next, field) => ({
      ...next,
      [field]: roundScoreWeightPercent(clampScoreWeightPercent(result[field]))
    }),
    {} as OptimizationScoreWeights
  );

  rounded[changedField] = nextChangedValue;
  return correctScoreWeightTotal(rounded, changedField);
};

const stagedTuningFields: Array<keyof OptimizationStagedTuningPercentages> = [
  "p",
  "i",
  "d"
];

const roundTuningPercent = (value: number): number =>
  Number(value.toFixed(3));

const sanitizeTuningPercent = (value: number, fallback: number): number =>
  roundTuningPercent(
    clamp(
      Number.isFinite(value) ? value : fallback,
      STAGED_TUNING_PERCENTAGE_MIN,
      STAGED_TUNING_PERCENTAGE_MAX
    )
  );

const sanitizeTuningPercentList = (
  values: unknown,
  fallback: number[]
): number[] => {
  const source = Array.isArray(values) ? values : [];

  return Array.from({ length: STAGED_TUNING_PERCENTAGE_COUNT }, (_, index) =>
    sanitizeTuningPercent(Number(source[index]), fallback[index] ?? 0)
  );
};

export const sanitizeStagedTuningPercentages = (
  percentages?: Partial<OptimizationStagedTuningPercentages>
): OptimizationStagedTuningPercentages => {
  const next = {} as OptimizationStagedTuningPercentages;

  for (const field of stagedTuningFields) {
    next[field] = sanitizeTuningPercentList(
      percentages?.[field],
      DEFAULT_STAGED_TUNING_PERCENTAGES[field]
    );
  }

  return next;
};

export const sanitizeMicroAdjustmentPercent = (value?: number): number =>
  roundTuningPercent(
    clamp(
      Number.isFinite(value) ? value! : DEFAULT_MICRO_ADJUSTMENT_PERCENT,
      MICRO_ADJUSTMENT_PERCENT_MIN,
      MICRO_ADJUSTMENT_PERCENT_MAX
    )
  );

export const expandStagedTuningPercentages = (percentages?: number[]): number[] => {
  const [small, medium, large] = sanitizeTuningPercentList(
    percentages,
    DEFAULT_STAGED_TUNING_PERCENTAGES.p
  ).sort((a, b) => a - b);

  return [
    -Number((large ?? 0).toFixed(3)),
    -Number((medium ?? 0).toFixed(3)),
    -Number((small ?? 0).toFixed(3)),
    Number((small ?? 0).toFixed(3)),
    Number((medium ?? 0).toFixed(3)),
    Number((large ?? 0).toFixed(3))
  ];
};

export const buildStagedTuningRatios = (percentages?: number[]): number[] =>
  expandStagedTuningPercentages(percentages).map((percent) =>
    Number((1 + percent / 100).toFixed(6))
  );

export const normalizeOptimizationScoreWeights = (
  weights: OptimizationScoreWeights
): OptimizationScoreWeights => {
  const sanitized = {
    itae: Number.isFinite(weights.itae) ? Math.max(0, weights.itae) : 0,
    overshoot: Number.isFinite(weights.overshoot)
      ? Math.max(0, weights.overshoot)
      : 0,
    settlingTime: Number.isFinite(weights.settlingTime)
      ? Math.max(0, weights.settlingTime)
      : 0,
    steadyError: Number.isFinite(weights.steadyError)
      ? Math.max(0, weights.steadyError)
      : 0,
    controlRipple: Number.isFinite(weights.controlRipple)
      ? Math.max(0, weights.controlRipple)
      : 0
  };
  const total =
    sanitized.itae +
    sanitized.overshoot +
    sanitized.settlingTime +
    sanitized.steadyError +
    sanitized.controlRipple;

  if (total <= 0) {
    return { ...conservativeScoreWeights };
  }

  return {
    itae: sanitized.itae / total,
    overshoot: sanitized.overshoot / total,
    settlingTime: sanitized.settlingTime / total,
    steadyError: sanitized.steadyError / total,
    controlRipple: sanitized.controlRipple / total
  };
};

const scoreProfileDefinitions: Record<
  OptimizationScoreProfile,
  {
    label: string;
    description: string;
    weights: OptimizationScoreWeights;
  }
> = {
  balanced: {
    label: "平衡型",
    description: "优先兼顾综合误差、超调和调节时间，适合大多数首次试跑场景。",
    weights: {
      itae: 0.45,
      overshoot: 0.2,
      settlingTime: 0.2,
      steadyError: 0.1,
      controlRipple: 0.05
    }
  },
  conservative: {
    label: "保守型",
    description: "更强调压制超调和振荡，适合希望响应更稳、更不冒进的场景。",
    weights: conservativeScoreWeights
  },
  "actuator-friendly": {
    label: "执行器保护型",
    description: "更关注控制输出抖动和执行器负担，适合现场设备不希望频繁大动作的场景。",
    weights: {
      itae: 0.3,
      overshoot: 0.2,
      settlingTime: 0.15,
      steadyError: 0.1,
      controlRipple: 0.25
    }
  },
  custom: {
    label: "自定义权重",
    description: "使用高级选项里的自定义评分权重，系统会自动按合计归一化。",
    weights: DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS
  }
};

const optimizationStrategyDefinitions: Record<
  OptimizationStrategy,
  {
    label: string;
    description: string;
  }
> = {
  staged: {
    label: "分阶段整定",
    description: "按 P -> I -> D -> 小范围微调的人工整定思路逐步试探，默认更稳、更可解释。"
  },
  pso: {
    label: "PSO 粒子群",
    description: "围绕当前 PID 做保守粒子群搜索，适合已有较好初值后继续探索。"
  }
};

const normalizationFloors = {
  itae: 0.05,
  overshoot: 0.02,
  settlingTimeMs: 100,
  steadyError: 0.02,
  controlRipple: 0.02
} as const;

const normalizeAgainstBaseline = (
  candidateValue: number,
  baselineValue: number,
  floor: number
): number => (candidateValue + floor) / (baselineValue + floor);

export const listOptimizationScoreProfiles = (): Array<{
  value: OptimizationScoreProfile;
  label: string;
  description: string;
}> =>
  (Object.entries(scoreProfileDefinitions) as Array<
    [
      OptimizationScoreProfile,
      {
        label: string;
        description: string;
        weights: OptimizationScoreWeights;
      }
    ]
  >).map(([value, definition]) => ({
    value,
    label: definition.label,
    description: definition.description
  }));

export const listOptimizationStrategies = (): Array<{
  value: OptimizationStrategy;
  label: string;
  description: string;
}> =>
  (Object.entries(optimizationStrategyDefinitions) as Array<
    [
      OptimizationStrategy,
      {
        label: string;
        description: string;
      }
    ]
  >).map(([value, definition]) => ({
    value,
    label: definition.label,
    description: definition.description
  }));

export const getOptimizationStrategyLabel = (
  strategy: OptimizationStrategy
): string => optimizationStrategyDefinitions[strategy].label;

export const getOptimizationStrategyDescription = (
  strategy: OptimizationStrategy
): string => optimizationStrategyDefinitions[strategy].description;

export const getOptimizationScoreProfileLabel = (
  profile: OptimizationScoreProfile
): string => scoreProfileDefinitions[profile].label;

export const getOptimizationScoreProfileDescription = (
  profile: OptimizationScoreProfile
): string => scoreProfileDefinitions[profile].description;

export const getOptimizationScoreWeights = (
  profile: OptimizationScoreProfile,
  customScoreWeights?: OptimizationScoreWeights
): OptimizationScoreWeights =>
  profile === "custom"
    ? normalizeOptimizationScoreWeights(
        customScoreWeights ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS
      )
    : { ...scoreProfileDefinitions[profile].weights };

export const calculateOptimizationScore = (
  metrics: PerformanceMetrics,
  baselineMetrics: PerformanceMetrics,
  scoreProfile: OptimizationScoreProfile,
  customScoreWeights?: OptimizationScoreWeights
): number => {
  const weights = getOptimizationScoreWeights(scoreProfile, customScoreWeights);

  const score =
    normalizeAgainstBaseline(
      metrics.itae,
      baselineMetrics.itae,
      normalizationFloors.itae
    ) *
      weights.itae +
    normalizeAgainstBaseline(
      metrics.overshoot,
      baselineMetrics.overshoot,
      normalizationFloors.overshoot
    ) *
      weights.overshoot +
    normalizeAgainstBaseline(
      metrics.settlingTimeMs,
      baselineMetrics.settlingTimeMs,
      normalizationFloors.settlingTimeMs
    ) *
      weights.settlingTime +
    normalizeAgainstBaseline(
      metrics.steadyError,
      baselineMetrics.steadyError,
      normalizationFloors.steadyError
    ) *
      weights.steadyError +
    normalizeAgainstBaseline(
      metrics.controlRipple,
      baselineMetrics.controlRipple,
      normalizationFloors.controlRipple
    ) *
      weights.controlRipple;

  return Number(score.toFixed(4));
};

const compareByTime = (
  left: ParsedSample,
  right: ParsedSample,
  getSampleTime: (sample: ParsedSample) => number
): number => getSampleTime(left) - getSampleTime(right);

const resolveTimeDomain = (
  samples: ParsedSample[],
  stepStartedAt: number,
  baselineDurationMs: number
): TimeDomain => {
  const baselineByReceiveTime = samples
    .filter(
      (sample) =>
        sample.receivedAt < stepStartedAt &&
        stepStartedAt - sample.receivedAt <= baselineDurationMs &&
        Number.isFinite(sample.sampleTimestampMs)
    )
    .sort((left, right) => left.receivedAt - right.receivedAt);

  const lastBaselineSample = baselineByReceiveTime.at(-1);
  if (!lastBaselineSample) {
    return {
      stepStartedAt,
      getSampleTime: (sample) => sample.receivedAt
    };
  }

  const offsetMs = lastBaselineSample.receivedAt - lastBaselineSample.sampleTimestampMs;
  return {
    stepStartedAt: stepStartedAt - offsetMs,
    getSampleTime: (sample) => sample.sampleTimestampMs
  };
};

export const inspectClosedLoopSettling = ({
  samples,
  stepStartedAt,
  targetSetpoint,
  baselineDurationMs = 500,
  tailDurationMs = 900
}: ClosedLoopInput): ClosedLoopSettledDiagnostics => {
  const timeDomain = resolveTimeDomain(samples, stepStartedAt, baselineDurationMs);
  const relevant = samples
    .filter(
      (sample) =>
        timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt - baselineDurationMs
    )
    .sort((left, right) => compareByTime(left, right, timeDomain.getSampleTime));
  const baselineSamples = relevant.filter(
    (sample) =>
      timeDomain.getSampleTime(sample) < timeDomain.stepStartedAt &&
      timeDomain.stepStartedAt - timeDomain.getSampleTime(sample) <= baselineDurationMs
  );
  const postStepSamples = relevant.filter(
    (sample) => timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt
  );

  if (baselineSamples.length < 2 || postStepSamples.length < 6) {
    return {
      settled: false,
      reason:
        baselineSamples.length < 2 ? "not-enough-baseline" : "not-enough-post-step",
      baselineSampleCount: baselineSamples.length,
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs: 0,
      baselineValue: 0,
      stepAmplitude: 0,
      acceptableBand: 0,
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: 0
    };
  }

  const baselineValue = average(baselineSamples.map((sample) => sample.actual));
  const stepAmplitude = Math.abs(targetSetpoint - baselineValue);
  if (!Number.isFinite(stepAmplitude) || stepAmplitude <= 0.2) {
    return {
      settled: false,
      reason: "too-small-step",
      baselineSampleCount: baselineSamples.length,
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs: 0,
      baselineValue,
      stepAmplitude,
      acceptableBand: 0,
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: 0
    };
  }

  const lastSample = postStepSamples.at(-1);
  if (!lastSample) {
    return {
      settled: false,
      reason: "not-enough-post-step",
      baselineSampleCount: baselineSamples.length,
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs: 0,
      baselineValue,
      stepAmplitude,
      acceptableBand: 0,
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: 0
    };
  }

  const lastTimestamp = timeDomain.getSampleTime(lastSample);
  const elapsedMs = lastTimestamp - timeDomain.stepStartedAt;
  if (elapsedMs < Math.max(tailDurationMs, 1_200)) {
    return {
      settled: false,
      reason: "warming-up",
      baselineSampleCount: baselineSamples.length,
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs,
      baselineValue,
      stepAmplitude,
      acceptableBand: Math.max(stepAmplitude * 0.05, 0.2),
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: Math.max(0.18, stepAmplitude * 0.03)
    };
  }

  const tailSamples = postStepSamples.filter(
    (sample) => lastTimestamp - timeDomain.getSampleTime(sample) <= tailDurationMs
  );
  if (tailSamples.length < 5) {
    return {
      settled: false,
      reason: "not-enough-tail-samples",
      baselineSampleCount: baselineSamples.length,
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: tailSamples.length,
      elapsedMs,
      baselineValue,
      stepAmplitude,
      acceptableBand: Math.max(stepAmplitude * 0.05, 0.2),
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: Math.max(0.18, stepAmplitude * 0.03)
    };
  }

  const acceptableBand = Math.max(stepAmplitude * 0.05, 0.2);
  const tailErrors = tailSamples.map((sample) => Math.abs(targetSetpoint - sample.actual));
  const tailInputs = tailSamples.map((sample) => sample.input);
  const maxTailError = Math.max(...tailErrors);
  const inputRipple = Math.max(...tailInputs) - Math.min(...tailInputs);
  const inputRippleLimit = Math.max(0.18, stepAmplitude * 0.03);
  const settled = maxTailError <= acceptableBand && inputRipple <= inputRippleLimit;

  return {
    settled,
    reason:
      maxTailError > acceptableBand
        ? "error-out-of-band"
        : inputRipple > inputRippleLimit
          ? "input-ripple-too-large"
          : "steady",
    baselineSampleCount: baselineSamples.length,
    postStepSampleCount: postStepSamples.length,
    tailSampleCount: tailSamples.length,
    elapsedMs,
    baselineValue: Number(baselineValue.toFixed(4)),
    stepAmplitude: Number(stepAmplitude.toFixed(4)),
    acceptableBand: Number(acceptableBand.toFixed(4)),
    maxTailError: Number(maxTailError.toFixed(4)),
    inputRipple: Number(inputRipple.toFixed(4)),
    inputRippleLimit: Number(inputRippleLimit.toFixed(4))
  };
};

export const detectClosedLoopSettled = (input: ClosedLoopInput): boolean =>
  inspectClosedLoopSettling(input).settled;

export const inspectClosedLoopTracking = ({
  samples,
  observationStartedAt,
  targetSetpoint,
  tailDurationMs = 900,
  warmupMs = 1_200
}: ClosedLoopTrackingInput): ClosedLoopTrackingDiagnostics => {
  const timeDomain = resolveTimeDomain(samples, observationStartedAt, 500);
  const postStepSamples = samples
    .filter((sample) => timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt)
    .sort((left, right) => compareByTime(left, right, timeDomain.getSampleTime));

  if (postStepSamples.length < 6) {
    return {
      settled: false,
      reason: "not-enough-post-step",
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs: 0,
      acceptableBand: Math.max(Math.abs(targetSetpoint) * 0.0125, 0.2),
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: Math.max(0.18, Math.abs(targetSetpoint) * 0.0075)
    };
  }

  const lastSample = postStepSamples.at(-1);
  if (!lastSample) {
    return {
      settled: false,
      reason: "not-enough-post-step",
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs: 0,
      acceptableBand: Math.max(Math.abs(targetSetpoint) * 0.0125, 0.2),
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: Math.max(0.18, Math.abs(targetSetpoint) * 0.0075)
    };
  }

  const lastTimestamp = timeDomain.getSampleTime(lastSample);
  const elapsedMs = lastTimestamp - timeDomain.stepStartedAt;
  const acceptableBand = Math.max(Math.abs(targetSetpoint) * 0.0125, 0.2);
  const inputRippleLimit = Math.max(0.18, Math.abs(targetSetpoint) * 0.0075);

  if (elapsedMs < Math.max(tailDurationMs, warmupMs)) {
    return {
      settled: false,
      reason: "warming-up",
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: 0,
      elapsedMs,
      acceptableBand: Number(acceptableBand.toFixed(4)),
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: Number(inputRippleLimit.toFixed(4))
    };
  }

  const tailSamples = postStepSamples.filter(
    (sample) => lastTimestamp - timeDomain.getSampleTime(sample) <= tailDurationMs
  );
  if (tailSamples.length < 5) {
    return {
      settled: false,
      reason: "not-enough-tail-samples",
      postStepSampleCount: postStepSamples.length,
      tailSampleCount: tailSamples.length,
      elapsedMs,
      acceptableBand: Number(acceptableBand.toFixed(4)),
      maxTailError: 0,
      inputRipple: 0,
      inputRippleLimit: Number(inputRippleLimit.toFixed(4))
    };
  }

  const tailErrors = tailSamples.map((sample) => Math.abs(targetSetpoint - sample.actual));
  const tailInputs = tailSamples.map((sample) => sample.input);
  const maxTailError = Math.max(...tailErrors);
  const inputRipple = Math.max(...tailInputs) - Math.min(...tailInputs);
  const settled = maxTailError <= acceptableBand && inputRipple <= inputRippleLimit;

  return {
    settled,
    reason:
      maxTailError > acceptableBand
        ? "error-out-of-band"
        : inputRipple > inputRippleLimit
          ? "input-ripple-too-large"
          : "steady",
    postStepSampleCount: postStepSamples.length,
    tailSampleCount: tailSamples.length,
    elapsedMs,
    acceptableBand: Number(acceptableBand.toFixed(4)),
    maxTailError: Number(maxTailError.toFixed(4)),
    inputRipple: Number(inputRipple.toFixed(4)),
    inputRippleLimit: Number(inputRippleLimit.toFixed(4))
  };
};

export const evaluateClosedLoopResponse = ({
  samples,
  stepStartedAt,
  targetSetpoint,
  baselineDurationMs = 500,
  tailDurationMs = 900
}: ClosedLoopInput): PerformanceMetrics => {
  const metrics = evaluateStepResponseMetrics({
    samples,
    stepStartedAt,
    targetSetpoint,
    baselineDurationMs,
    tailDurationMs
  });

  const score =
    metrics.itae +
    metrics.overshoot * 0.8 +
    (metrics.settlingTimeMs / 1000) * 0.6 +
    metrics.steadyError * 0.4 +
    metrics.controlRipple * 0.2;

  return {
    ...metrics,
    score: Number(score.toFixed(4))
  };
};

export const evaluateStepResponseMetrics = ({
  samples,
  stepStartedAt,
  targetSetpoint,
  baselineDurationMs = 500,
  tailDurationMs = 900
}: ClosedLoopInput): StepResponseMetrics => {
  const timeDomain = resolveTimeDomain(samples, stepStartedAt, baselineDurationMs);
  const relevant = samples
    .filter(
      (sample) =>
        timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt - baselineDurationMs
    )
    .sort((left, right) => compareByTime(left, right, timeDomain.getSampleTime));
  const baselineSamples = relevant.filter(
    (sample) =>
      timeDomain.getSampleTime(sample) < timeDomain.stepStartedAt &&
      timeDomain.stepStartedAt - timeDomain.getSampleTime(sample) <= baselineDurationMs
  );
  const postStepSamples = relevant.filter(
    (sample) => timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt
  );

  if (baselineSamples.length < 2 || postStepSamples.length < 6) {
    throw new Error("闭环优化采样点不足，无法完成评分");
  }

  const baselineValue = average(baselineSamples.map((sample) => sample.actual));
  const stepAmplitude = Math.abs(targetSetpoint - baselineValue);
  if (!Number.isFinite(stepAmplitude) || stepAmplitude <= 0.2) {
    throw new Error("设定值阶跃过小，无法进行闭环优化");
  }

  let itae = 0;
  for (let index = 1; index < postStepSamples.length; index += 1) {
    const previous = postStepSamples[index - 1];
    const current = postStepSamples[index];
    const dtSeconds =
      (timeDomain.getSampleTime(current) - timeDomain.getSampleTime(previous)) / 1000;
    if (dtSeconds <= 0) {
      continue;
    }

    const elapsedSeconds =
      (timeDomain.getSampleTime(current) - timeDomain.stepStartedAt) / 1000;
    const error = Math.abs(targetSetpoint - current.actual);
    itae += error * Math.max(elapsedSeconds, 0) * dtSeconds;
  }

  const direction = targetSetpoint >= baselineValue ? 1 : -1;
  const actualValues = postStepSamples.map((sample) => sample.actual);
  const peakValue =
    direction > 0 ? Math.max(...actualValues) : Math.min(...actualValues);
  const overshoot =
    direction > 0
      ? Math.max(0, peakValue - targetSetpoint) / stepAmplitude
      : Math.max(0, targetSetpoint - peakValue) / stepAmplitude;

  const settleBand = Math.max(stepAmplitude * 0.05, 0.2);
  const stableHoldMs = 600;
  let settlingTimeMs = timeDomain.getSampleTime(postStepSamples.at(-1)!) - timeDomain.stepStartedAt;
  for (let index = 0; index < postStepSamples.length; index += 1) {
    const sample = postStepSamples[index];
    const sampleTime = timeDomain.getSampleTime(sample);
    const windowSamples = postStepSamples.filter(
      (candidate) =>
        timeDomain.getSampleTime(candidate) >= sampleTime &&
        timeDomain.getSampleTime(candidate) <= sampleTime + stableHoldMs
    );

    if (
      windowSamples.length >= 4 &&
      windowSamples.every(
        (candidate) => Math.abs(targetSetpoint - candidate.actual) <= settleBand
      )
    ) {
      settlingTimeMs = sampleTime - timeDomain.stepStartedAt;
      break;
    }
  }

  const lastTimestamp = timeDomain.getSampleTime(postStepSamples.at(-1)!);
  const tailSamples = postStepSamples.filter(
    (sample) => lastTimestamp - timeDomain.getSampleTime(sample) <= tailDurationMs
  );
  const steadyError = average(
    tailSamples.map((sample) => Math.abs(targetSetpoint - sample.actual))
  );
  const tailInputs = tailSamples.map((sample) => sample.input);
  const controlRipple = Math.max(...tailInputs) - Math.min(...tailInputs);

  return {
    itae: Number(itae.toFixed(4)),
    overshoot: Number(overshoot.toFixed(4)),
    settlingTimeMs: Number(settlingTimeMs.toFixed(0)),
    steadyError: Number(steadyError.toFixed(4)),
    controlRipple: Number(controlRipple.toFixed(4))
  };
};

export const summarizeStepResponseMetrics = (
  metricsList: StepResponseMetrics[]
): StepResponseMetrics => {
  if (metricsList.length === 0) {
    throw new Error("没有可汇总的阶跃响应指标");
  }

  const averageMetric = (
    selector: (metrics: StepResponseMetrics) => number
  ): number => metricsList.reduce((sum, metrics) => sum + selector(metrics), 0) / metricsList.length;

  return {
    itae: Number(averageMetric((metrics) => metrics.itae).toFixed(4)),
    overshoot: Number(averageMetric((metrics) => metrics.overshoot).toFixed(4)),
    settlingTimeMs: Number(averageMetric((metrics) => metrics.settlingTimeMs).toFixed(0)),
    steadyError: Number(averageMetric((metrics) => metrics.steadyError).toFixed(4)),
    controlRipple: Number(averageMetric((metrics) => metrics.controlRipple).toFixed(4))
  };
};

export const combinePerformanceMetrics = (
  metricsList: PerformanceMetrics[],
  {
    baselineMetricsList,
    scoreProfile = "balanced",
    customScoreWeights
  }: CombineMetricsOptions = {}
): PerformanceMetrics => {
  if (metricsList.length === 0) {
    throw new Error("没有可合并的闭环性能指标");
  }

  const averageMetric = (
    selector: (metrics: PerformanceMetrics, index: number) => number
  ): number =>
    metricsList.reduce((sum, metrics, index) => sum + selector(metrics, index), 0) /
    metricsList.length;

  const score =
    baselineMetricsList && baselineMetricsList.length === metricsList.length
      ? Number(
          averageMetric((metrics, index) =>
            calculateOptimizationScore(
              metrics,
              baselineMetricsList[index]!,
              scoreProfile,
              customScoreWeights
            )
          ).toFixed(4)
        )
      : Number(averageMetric((metrics) => metrics.score).toFixed(4));

  return {
    itae: Number(averageMetric((metrics) => metrics.itae).toFixed(4)),
    overshoot: Number(averageMetric((metrics) => metrics.overshoot).toFixed(4)),
    settlingTimeMs: Number(averageMetric((metrics) => metrics.settlingTimeMs).toFixed(0)),
    steadyError: Number(averageMetric((metrics) => metrics.steadyError).toFixed(4)),
    controlRipple: Number(averageMetric((metrics) => metrics.controlRipple).toFixed(4)),
    score
  };
};

export const buildOptimizationTargets = (
  config: OptimizationConfig
): [number, number, number] => {
  const center = Number(config.targetSetpoint.toFixed(3));
  const delta = Number(config.maxStepDelta.toFixed(3));

  return [
    Number((center - delta).toFixed(3)),
    center,
    Number((center + delta).toFixed(3))
  ];
};

export const generatePidCandidates = (
  currentPid: PidValues,
  trialIndex: number
): PidValues[] => {
  const fieldOrder: Array<keyof PidValues> = ["p", "i", "d"];
  const field = fieldOrder[trialIndex % fieldOrder.length];
  const percent = field === "d" ? 0.05 : 0.1;
  const baseValue = currentPid[field];
  const delta = Math.max(Math.abs(baseValue) * percent, field === "d" ? 0.01 : 0.05);

  return [delta, -delta].map((offset) => ({
    ...currentPid,
    [field]: Number(clamp(baseValue + offset, 0, 500).toFixed(3))
  }));
};

export const generateStagedProportionalCandidates = (
  currentPid: PidValues,
  minimumPid: PidValues = { p: 0, i: 0, d: 0 },
  ratios = buildStagedTuningRatios(DEFAULT_STAGED_TUNING_PERCENTAGES.p)
): PidValues[] => {
  const seen = new Set<string>();

  return ratios
    .map((ratio) => ({
      p: Number(clamp(currentPid.p * ratio, minimumPid.p, 500).toFixed(3)),
      i: clamp(currentPid.i, minimumPid.i, 500),
      d: clamp(currentPid.d, minimumPid.d, 500)
    }))
    .filter((candidate) => {
      const key = `${candidate.p.toFixed(3)}:${candidate.i}:${candidate.d}`;
      const isCurrent =
        candidate.p === currentPid.p &&
        candidate.i === currentPid.i &&
        candidate.d === currentPid.d;
      if (seen.has(key) || isCurrent) {
        return false;
      }
      seen.add(key);
      return true;
    });
};

export const generateStagedIntegralCandidates = (
  currentPid: PidValues,
  minimumPid: PidValues = { p: 0, i: 0, d: 0 },
  ratios = buildStagedTuningRatios(DEFAULT_STAGED_TUNING_PERCENTAGES.i)
): PidValues[] => {
  const integralBase = Math.max(
    currentPid.i,
    currentPid.p * 0.02,
    minimumPid.i + 0.005
  );
  const seen = new Set<string>();

  return ratios
    .map((ratio) => ({
      p: clamp(currentPid.p, minimumPid.p, 500),
      i: Number(clamp(integralBase * ratio, minimumPid.i, 500).toFixed(6)),
      d: clamp(currentPid.d, minimumPid.d, 500)
    }))
    .filter((candidate) => {
      const key = `${candidate.p}:${candidate.i.toFixed(6)}:${candidate.d}`;
      const isCurrent =
        candidate.p === currentPid.p &&
        candidate.i === currentPid.i &&
        candidate.d === currentPid.d;
      if (seen.has(key) || isCurrent) {
        return false;
      }
      seen.add(key);
      return true;
    });
};

export const generateStagedDerivativeCandidates = (
  currentPid: PidValues,
  minimumPid: PidValues = { p: 0, i: 0, d: 0 },
  ratios = buildStagedTuningRatios(DEFAULT_STAGED_TUNING_PERCENTAGES.d)
): PidValues[] => {
  const derivativeBase = Math.max(
    currentPid.d,
    currentPid.p * 0.005,
    minimumPid.d + 0.002
  );
  const seen = new Set<string>();

  return ratios
    .map((ratio) => ({
      p: clamp(currentPid.p, minimumPid.p, 500),
      i: clamp(currentPid.i, minimumPid.i, 500),
      d: Number(clamp(derivativeBase * ratio, minimumPid.d, 500).toFixed(6))
    }))
    .filter((candidate) => {
      const key = `${candidate.p}:${candidate.i}:${candidate.d.toFixed(6)}`;
      const isCurrent =
        candidate.p === currentPid.p &&
        candidate.i === currentPid.i &&
        candidate.d === currentPid.d;
      if (seen.has(key) || isCurrent) {
        return false;
      }
      seen.add(key);
      return true;
    });
};

export const generateStagedMicroAdjustmentCandidates = (
  currentPid: PidValues,
  minimumPid: PidValues = { p: 0, i: 0, d: 0 },
  microAdjustmentPercent = DEFAULT_MICRO_ADJUSTMENT_PERCENT
): PidValues[] => {
  const percent = sanitizeMicroAdjustmentPercent(microAdjustmentPercent);
  if (percent <= 0) {
    return [];
  }

  const ratios = [
    Number((1 - percent / 100).toFixed(6)),
    Number((1 + percent / 100).toFixed(6))
  ];
  const candidates = [
    { ...currentPid, p: currentPid.p * ratios[0]! },
    { ...currentPid, p: currentPid.p * ratios[1]! },
    { ...currentPid, i: currentPid.i * ratios[0]! },
    { ...currentPid, i: currentPid.i * ratios[1]! },
    { ...currentPid, d: currentPid.d * ratios[0]! },
    { ...currentPid, d: currentPid.d * ratios[1]! }
  ].map((candidate) => ({
    p: Number(clamp(candidate.p, minimumPid.p, 500).toFixed(3)),
    i: Number(clamp(candidate.i, minimumPid.i, 500).toFixed(6)),
    d: Number(clamp(candidate.d, minimumPid.d, 500).toFixed(6))
  }));
  const seen = new Set<string>();

  return candidates.filter((candidate) => {
    const key = `${candidate.p.toFixed(3)}:${candidate.i.toFixed(6)}:${candidate.d.toFixed(6)}`;
    const isCurrent =
      candidate.p === currentPid.p &&
      candidate.i === currentPid.i &&
      candidate.d === currentPid.d;
    if (seen.has(key) || isCurrent) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

export const isMeaningfulImprovement = (
  baselineScore: number,
  candidateScore: number
): boolean => {
  if (!Number.isFinite(baselineScore) || baselineScore <= 0) {
    return candidateScore < baselineScore;
  }

  return candidateScore < baselineScore;
};

const formatRatioPercent = (value: number): string =>
  `${(value * 100).toFixed(1)}%`;

export const assessOptimizationCandidate = (
  currentBestMetrics: PerformanceMetrics,
  candidateMetrics: PerformanceMetrics
): OptimizationAcceptanceResult => {
  if (!isMeaningfulImprovement(currentBestMetrics.score, candidateMetrics.score)) {
    return {
      accepted: false,
      reason: "该粒子综合评分未优于当前最佳，已回退"
    };
  }

  const overshootLimit =
    currentBestMetrics.overshoot +
    Math.max(currentBestMetrics.overshoot * 0.2, 0.03);
  if (candidateMetrics.overshoot > overshootLimit) {
    return {
      accepted: false,
      reason: `该粒子超调由 ${formatRatioPercent(
        currentBestMetrics.overshoot
      )} 增至 ${formatRatioPercent(candidateMetrics.overshoot)}，超过安全门限，已回退`
    };
  }

  const rippleLimit =
    currentBestMetrics.controlRipple +
    Math.max(currentBestMetrics.controlRipple * 0.25, 0.03);
  if (candidateMetrics.controlRipple > rippleLimit) {
    return {
      accepted: false,
      reason: `该粒子控制输出波动由 ${currentBestMetrics.controlRipple.toFixed(
        4
      )} 增至 ${candidateMetrics.controlRipple.toFixed(4)}，超过安全门限，已回退`
    };
  }

  const steadyErrorLimit =
    currentBestMetrics.steadyError +
    Math.max(currentBestMetrics.steadyError * 0.3, 0.05);
  if (candidateMetrics.steadyError > steadyErrorLimit) {
    return {
      accepted: false,
      reason: `该粒子稳态误差由 ${currentBestMetrics.steadyError.toFixed(
        4
      )} 增至 ${candidateMetrics.steadyError.toFixed(4)}，超过安全门限，已回退`
    };
  }

  return {
    accepted: true,
    reason: "该粒子评分有明确提升，且超调/波动未超过安全门限，已保留"
  };
};

export const assessOptimizationPrefilter = (
  referenceMetrics: PerformanceMetrics,
  candidateMetrics: PerformanceMetrics,
  scoreProfile: OptimizationScoreProfile = "conservative",
  customScoreWeights?: OptimizationScoreWeights
): OptimizationAcceptanceResult => {
  const overshootLimit =
    referenceMetrics.overshoot +
    Math.max(referenceMetrics.overshoot * 0.6, 0.08);
  if (candidateMetrics.overshoot > overshootLimit) {
    return {
      accepted: false,
      reason: `快速预筛未通过：超调由 ${formatRatioPercent(
        referenceMetrics.overshoot
      )} 增至 ${formatRatioPercent(candidateMetrics.overshoot)}`
    };
  }

  const rippleLimit =
    referenceMetrics.controlRipple +
    Math.max(referenceMetrics.controlRipple * 0.75, 0.08);
  if (candidateMetrics.controlRipple > rippleLimit) {
    return {
      accepted: false,
      reason: `快速预筛未通过：控制输出波动由 ${referenceMetrics.controlRipple.toFixed(
        4
      )} 增至 ${candidateMetrics.controlRipple.toFixed(4)}`
    };
  }

  const steadyErrorLimit =
    referenceMetrics.steadyError +
    Math.max(referenceMetrics.steadyError * 1.0, 0.25);
  if (candidateMetrics.steadyError > steadyErrorLimit) {
    return {
      accepted: false,
      reason: `快速预筛未通过：稳态误差由 ${referenceMetrics.steadyError.toFixed(
        4
      )} 增至 ${candidateMetrics.steadyError.toFixed(4)}`
    };
  }

  const normalizedScore = calculateOptimizationScore(
    candidateMetrics,
    referenceMetrics,
    scoreProfile,
    customScoreWeights
  );
  if (normalizedScore > 1.45) {
    return {
      accepted: false,
      reason: `快速预筛未通过：单点综合评分变为基线的 ${normalizedScore.toFixed(
        2
      )} 倍`
    };
  }

  return {
    accepted: true,
    reason: "快速预筛通过，继续完整三点测试"
  };
};

export const validateOptimizationTarget = (
  currentSetpoint: number,
  config: OptimizationConfig
): string | null => {
  if (!Number.isFinite(config.targetSetpoint)) {
    return "测试目标值必须是有效数字";
  }
  if (Math.abs(config.targetSetpoint - currentSetpoint) > config.maxStepDelta) {
    return `当前目标值必须落在测试目标值的正负 ${config.maxStepDelta.toFixed(3)} 范围内`;
  }
  if (config.maxStepDelta <= 0) {
    return "目标值正负变化范围必须大于 0";
  }
  if (config.strategy === "pso") {
    if (config.swarmSize < 2) {
      return "粒子数量至少为 2";
    }
    if (config.maxRounds < 1) {
      return "最大迭代数至少为 1";
    }
  }
  return null;
};
