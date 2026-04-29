import type { IdentificationResult, ParsedSample, PidValues } from "@shared/types";
import { clampFloatValue, normalizeFloatValue } from "@shared/float-utils";

interface IdentificationInput {
  samples: ParsedSample[];
  stepStartedAt: number;
  stepOutput: number;
  baselineDurationMs?: number;
  tailDurationMs?: number;
}

interface StepSteadyStateInput {
  samples: ParsedSample[];
  stepStartedAt: number;
  baselineDurationMs?: number;
  steadyWindowMs?: number;
  minimumSettledSamples?: number;
}

interface TimeDomain {
  stepStartedAt: number;
  getSampleTime(sample: ParsedSample): number;
}

interface StepResponseTimeline {
  timeDomain: TimeDomain;
  baselineSamples: ParsedSample[];
  postStepSamples: ParsedSample[];
}

interface DenoisedSample {
  sample: ParsedSample;
  actual: number;
}

export interface StepSteadyStateResult {
  steady: boolean;
  elapsedMs: number;
  observedAmplitude: number;
  reason:
    | "steady"
    | "not-enough-baseline"
    | "not-enough-post-step"
    | "warming-up"
    | "too-little-motion"
    | "not-enough-recent-samples"
    | "still-drifting";
}

const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const CONSERVATIVE_LAMBDA_DEAD_TIME_FACTOR = 3.5;
const CONSERVATIVE_LAMBDA_TIME_CONSTANT_FACTOR = 0.95;
const CONSERVATIVE_LAMBDA_MIN_MS = 150;
const CONSERVATIVE_INTEGRAL_TIME_FACTOR = 4.8;
const CONSERVATIVE_INTEGRAL_TIME_MIN_SECONDS = 3;
const CONSERVATIVE_DERIVATIVE_TIME_FACTOR = 0.75;
const PURE_P_TARGET_STEADY_ERROR_PERCENT = 18;
const PURE_P_MIN_STEADY_ERROR_PERCENT = 15;
const PURE_P_MAX_STEADY_ERROR_PERCENT = 20;

export interface SpeedLoopStageResponseMetrics {
  steadyActual: number;
  steadyError: number;
  steadyErrorPercent: number;
  overshootPercent: number;
  actualRipple: number;
  actualRipplePercent: number;
  inputRipple: number;
  settlingTimeMs: number;
}

export interface PureProportionalResponseMetrics {
  steadyActual: number;
  steadyError: number;
  steadyErrorPercent: number;
  overshootPercent: number;
  actualRipple: number;
  actualRipplePercent: number;
  inputRipple: number;
  score: number;
}

interface PureProportionalResponseInput {
  samples: ParsedSample[];
  targetSetpoint: number;
  observationStartedAt?: number;
  tailDurationMs?: number;
}

interface SpeedLoopStageResponseInput {
  samples: ParsedSample[];
  targetSetpoint: number;
  observationStartedAt?: number;
  tailDurationMs?: number;
  stableHoldMs?: number;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

const standardDeviation = (values: number[]): number => {
  if (values.length < 2) {
    return 0;
  }

  const center = average(values);
  const variance =
    values.reduce((sum, value) => sum + (value - center) ** 2, 0) / values.length;
  return Math.sqrt(variance);
};

const trimmedAverage = (values: number[]): number => {
  if (values.length <= 4) {
    return average(values);
  }

  const sorted = [...values].sort((left, right) => left - right);
  const trimCount = Math.max(1, Math.floor(sorted.length * 0.15));
  const trimmed = sorted.slice(trimCount, sorted.length - trimCount);
  return average(trimmed.length > 0 ? trimmed : sorted);
};

const valueRange = (values: number[]): number =>
  values.length === 0 ? 0 : Math.max(...values) - Math.min(...values);

export const buildPureProportionalSearchCandidates = (
  seedP = 0.2,
  minimumP = 0.02,
  maximumP = 500
): number[] => {
  const fixedCandidates = [
    0.02,
    0.04,
    0.06,
    0.08,
    0.12,
    0.18,
    0.27,
    0.4,
    0.6,
    0.9,
    1.3,
    1.9,
    2.8,
    4.2,
    6.3,
    9.5,
    14,
    21,
    32,
    48,
    72,
    108,
    160,
    240,
    360
  ];
  const seedCandidates =
    seedP > 0
      ? [0.2, 0.35, 0.5, 0.7, 0.9, 1.1, 1.4, 1.8, 2.4, 3.2].map(
          (ratio) => seedP * ratio
        )
      : [];
  const roundedMinimum = Math.max(0.001, minimumP);

  return Array.from(
    new Set(
      [...fixedCandidates, ...seedCandidates]
        .filter(
          (value) =>
            Number.isFinite(value) && value >= roundedMinimum && value <= maximumP
        )
        .map((value) => normalizeFloatValue(value))
    )
  ).sort((left, right) => left - right);
};

const uniqueSortedNumbers = (
  values: number[],
  minimumValue = 0,
  maximumValue = 500
): number[] =>
  Array.from(
    new Set(
      values
        .filter((value) => Number.isFinite(value))
        .map((value) => clampFloatValue(value, minimumValue, maximumValue))
    )
  ).sort((left, right) => left - right);

export const buildSpeedLoopIntegralSearchCandidates = (
  proportionalGain: number,
  maximumI = 500
): number[] =>
  uniqueSortedNumbers(
    [0, 0.003, 0.005, 0.0075, 0.01, 0.013, 0.017, 0.022, 0.028, 0.035].map(
      (ratio) => proportionalGain * ratio
    ),
    0,
    maximumI
  );

export const buildSpeedLoopDerivativeSearchCandidates = (
  proportionalGain: number,
  maximumD = 500
): number[] =>
  uniqueSortedNumbers(
    [0, 0.0002, 0.00035, 0.0005, 0.00075, 0.001, 0.00135, 0.0018, 0.0024].map(
      (ratio) => proportionalGain * ratio
    ),
    0,
    maximumD
  );

export const evaluatePureProportionalResponse = ({
  samples,
  targetSetpoint,
  observationStartedAt = 0,
  tailDurationMs = 900
}: PureProportionalResponseInput): PureProportionalResponseMetrics => {
  const relevant = samples
    .filter((sample) => sample.receivedAt >= observationStartedAt)
    .sort((left, right) => left.receivedAt - right.receivedAt);

  if (relevant.length < 6) {
    throw new Error("纯 P 辨识采样点不足，请延长采样时间");
  }

  const lastSample = relevant.at(-1) as ParsedSample;
  const tailSamples = relevant.filter(
    (sample) => lastSample.receivedAt - sample.receivedAt <= tailDurationMs
  );

  if (tailSamples.length < 4) {
    throw new Error("纯 P 辨识末段采样不足，请延长采样时间");
  }

  const targetMagnitude = Math.max(Math.abs(targetSetpoint), 0.001);
  const actualValues = tailSamples.map((sample) => sample.actual);
  const inputValues = tailSamples.map((sample) => sample.input);
  const steadyActual = trimmedAverage(actualValues);
  const steadyError = Math.abs(targetSetpoint - steadyActual);
  const steadyErrorPercent = (steadyError / targetMagnitude) * 100;
  const direction = targetSetpoint >= 0 ? 1 : -1;
  const peakActual =
    direction > 0 ? Math.max(...relevant.map((sample) => sample.actual)) : Math.min(...relevant.map((sample) => sample.actual));
  const overshoot =
    direction > 0
      ? Math.max(0, peakActual - targetSetpoint)
      : Math.max(0, targetSetpoint - peakActual);
  const overshootPercent = (overshoot / targetMagnitude) * 100;
  const actualRipple = valueRange(actualValues);
  const actualRipplePercent = (actualRipple / targetMagnitude) * 100;
  const inputRipple = valueRange(inputValues);
  const steadyErrorTargetDistance = Math.abs(
    steadyErrorPercent - PURE_P_TARGET_STEADY_ERROR_PERCENT
  );
  const bandPenalty =
    steadyErrorPercent < PURE_P_MIN_STEADY_ERROR_PERCENT
      ? (PURE_P_MIN_STEADY_ERROR_PERCENT - steadyErrorPercent) * 2.5
      : steadyErrorPercent > PURE_P_MAX_STEADY_ERROR_PERCENT
        ? (steadyErrorPercent - PURE_P_MAX_STEADY_ERROR_PERCENT) * 1.5
        : 0;
  const tooAggressivePenalty =
    steadyErrorPercent < 10 ? (10 - steadyErrorPercent) * 3 : 0;
  const score =
    steadyErrorTargetDistance +
    bandPenalty +
    tooAggressivePenalty +
    overshootPercent * 1.8 +
    actualRipplePercent * 0.35 +
    inputRipple * 8;

  return {
    steadyActual: normalizeFloatValue(steadyActual),
    steadyError: normalizeFloatValue(steadyError),
    steadyErrorPercent: normalizeFloatValue(steadyErrorPercent),
    overshootPercent: normalizeFloatValue(overshootPercent),
    actualRipple: normalizeFloatValue(actualRipple),
    actualRipplePercent: normalizeFloatValue(actualRipplePercent),
    inputRipple: normalizeFloatValue(inputRipple),
    score: Number(score.toFixed(4))
  };
};

export const evaluateSpeedLoopStageResponse = ({
  samples,
  targetSetpoint,
  observationStartedAt = 0,
  tailDurationMs = 900,
  stableHoldMs = 480
}: SpeedLoopStageResponseInput): SpeedLoopStageResponseMetrics => {
  const relevant = samples
    .filter((sample) => sample.receivedAt >= observationStartedAt)
    .sort((left, right) => left.receivedAt - right.receivedAt);

  if (relevant.length < 6) {
    throw new Error("速度环阶段辨识采样点不足，请延长采样时间");
  }

  const lastSample = relevant.at(-1) as ParsedSample;
  const tailSamples = relevant.filter(
    (sample) => lastSample.receivedAt - sample.receivedAt <= tailDurationMs
  );

  if (tailSamples.length < 4) {
    throw new Error("速度环阶段辨识末段采样不足，请延长采样时间");
  }

  const targetMagnitude = Math.max(Math.abs(targetSetpoint), 0.001);
  const actualValues = tailSamples.map((sample) => sample.actual);
  const inputValues = tailSamples.map((sample) => sample.input);
  const steadyActual = trimmedAverage(actualValues);
  const steadyError = Math.abs(targetSetpoint - steadyActual);
  const steadyErrorPercent = (steadyError / targetMagnitude) * 100;
  const direction = targetSetpoint >= 0 ? 1 : -1;
  const peakActual =
    direction > 0
      ? Math.max(...relevant.map((sample) => sample.actual))
      : Math.min(...relevant.map((sample) => sample.actual));
  const overshoot =
    direction > 0
      ? Math.max(0, peakActual - targetSetpoint)
      : Math.max(0, targetSetpoint - peakActual);
  const overshootPercent = (overshoot / targetMagnitude) * 100;
  const settleBand = Math.max(targetMagnitude * 0.05, 0.25);
  let settlingTimeMs = lastSample.receivedAt - observationStartedAt;

  for (let index = 0; index < relevant.length; index += 1) {
    const sample = relevant[index] as ParsedSample;
    const windowSamples = relevant.filter(
      (candidate) =>
        candidate.receivedAt >= sample.receivedAt &&
        candidate.receivedAt <= sample.receivedAt + stableHoldMs
    );

    if (
      windowSamples.length >= 3 &&
      windowSamples.every(
        (candidate) => Math.abs(targetSetpoint - candidate.actual) <= settleBand
      )
    ) {
      settlingTimeMs = sample.receivedAt - observationStartedAt;
      break;
    }
  }

  const actualRipple = valueRange(actualValues);
  const actualRipplePercent = (actualRipple / targetMagnitude) * 100;
  const inputRipple = valueRange(inputValues);

  return {
    steadyActual: normalizeFloatValue(steadyActual),
    steadyError: normalizeFloatValue(steadyError),
    steadyErrorPercent: normalizeFloatValue(steadyErrorPercent),
    overshootPercent: normalizeFloatValue(overshootPercent),
    actualRipple: normalizeFloatValue(actualRipple),
    actualRipplePercent: normalizeFloatValue(actualRipplePercent),
    inputRipple: normalizeFloatValue(inputRipple),
    settlingTimeMs: Number(settlingTimeMs.toFixed(0))
  };
};

export const scoreSpeedLoopIntegralCandidate = (
  metrics: SpeedLoopStageResponseMetrics,
  referenceMetrics?: SpeedLoopStageResponseMetrics
): number => {
  const settlingSeconds = metrics.settlingTimeMs / 1000;
  let score =
    metrics.steadyErrorPercent * 2.4 +
    metrics.overshootPercent * 1.8 +
    metrics.actualRipplePercent * 0.45 +
    metrics.inputRipple * 10 +
    settlingSeconds * 0.4;

  if (referenceMetrics) {
    score -= Math.min(
      10,
      Math.max(referenceMetrics.steadyErrorPercent - metrics.steadyErrorPercent, 0) * 0.9
    );
    score +=
      Math.max(metrics.steadyErrorPercent - referenceMetrics.steadyErrorPercent, 0) *
      1.5;
    score +=
      Math.max(metrics.overshootPercent - (referenceMetrics.overshootPercent + 3), 0) *
      2.3;
    score +=
      Math.max(metrics.actualRipplePercent - (referenceMetrics.actualRipplePercent + 1.5), 0) *
      0.9;
    score +=
      Math.max(metrics.inputRipple - (referenceMetrics.inputRipple * 1.35 + 0.03), 0) *
      28;
  }

  return Number(score.toFixed(4));
};

export const scoreSpeedLoopDerivativeCandidate = (
  metrics: SpeedLoopStageResponseMetrics,
  referenceMetrics?: SpeedLoopStageResponseMetrics
): number => {
  const settlingSeconds = metrics.settlingTimeMs / 1000;
  let score =
    metrics.overshootPercent * 2.4 +
    metrics.actualRipplePercent * 0.8 +
    metrics.inputRipple * 10 +
    metrics.steadyErrorPercent * 1.2 +
    settlingSeconds * 0.45;

  if (referenceMetrics) {
    score -= Math.min(
      10,
      Math.max(referenceMetrics.overshootPercent - metrics.overshootPercent, 0) * 1.1
    );
    score +=
      Math.max(metrics.overshootPercent - referenceMetrics.overshootPercent, 0) * 1.8;
    score +=
      Math.max(metrics.steadyErrorPercent - (referenceMetrics.steadyErrorPercent + 1.5), 0) *
      1.6;
    score +=
      Math.max(metrics.settlingTimeMs - (referenceMetrics.settlingTimeMs + 250), 0) /
      250 *
      0.9;
    score +=
      Math.max(metrics.inputRipple - (referenceMetrics.inputRipple * 1.25 + 0.02), 0) *
      30;
  }

  return Number(score.toFixed(4));
};

const byTime = (
  left: ParsedSample,
  right: ParsedSample,
  getSampleTime: (sample: ParsedSample) => number
): number => getSampleTime(left) - getSampleTime(right);

const toPidValues = (kp: number, tiSeconds: number, tdSeconds: number): PidValues => {
  const safeTi = Math.max(tiSeconds, 0.05);
  const p = clamp(kp, 0, 500);
  const i = clamp(kp / safeTi, 0, 500);
  const d = clamp(kp * Math.max(tdSeconds, 0), 0, 500);

  return {
    p: normalizeFloatValue(p),
    i: normalizeFloatValue(i),
    d: normalizeFloatValue(d)
  };
};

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

const buildStepResponseTimeline = (
  samples: ParsedSample[],
  stepStartedAt: number,
  baselineDurationMs: number
): StepResponseTimeline => {
  const timeDomain = resolveTimeDomain(samples, stepStartedAt, baselineDurationMs);
  const relevant = samples
    .filter(
      (sample) =>
        timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt - baselineDurationMs
    )
    .sort((left, right) => byTime(left, right, timeDomain.getSampleTime));

  return {
    timeDomain,
    baselineSamples: relevant.filter(
      (sample) =>
        timeDomain.getSampleTime(sample) < timeDomain.stepStartedAt &&
        timeDomain.stepStartedAt - timeDomain.getSampleTime(sample) <= baselineDurationMs
    ),
    postStepSamples: relevant.filter(
      (sample) => timeDomain.getSampleTime(sample) >= timeDomain.stepStartedAt
    )
  };
};

const averageSampleIntervalMs = (
  samples: ParsedSample[],
  getSampleTime: (sample: ParsedSample) => number
): number => {
  if (samples.length < 2) {
    return 0;
  }

  let total = 0;
  let count = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const interval = getSampleTime(samples[index]) - getSampleTime(samples[index - 1]);
    if (interval > 0 && Number.isFinite(interval)) {
      total += interval;
      count += 1;
    }
  }

  return count > 0 ? total / count : 0;
};

const medianDenoiseSamples = (samples: ParsedSample[], radius = 2): DenoisedSample[] => {
  if (samples.length === 0) {
    return [];
  }

  return samples.map((sample, index) => {
    const start = Math.max(0, index - radius);
    const end = Math.min(samples.length, index + radius + 1);
    return {
      sample,
      actual: median(samples.slice(start, end).map((candidate) => candidate.actual))
    };
  });
};

const denoiseSamples = (samples: ParsedSample[]): DenoisedSample[] => {
  const medianFiltered = medianDenoiseSamples(samples);
  if (medianFiltered.length === 0) {
    return [];
  }

  let ema = medianFiltered[0]!.actual;
  const alpha = 0.42;

  return samples.map((sample, index) => {
    const filtered = medianFiltered[index]?.actual ?? sample.actual;
    ema += (filtered - ema) * alpha;
    return {
      sample,
      actual: ema
    };
  });
};

const observedAmplitude = (baselineValue: number, postStepSamples: DenoisedSample[]): number => {
  const actualValues = postStepSamples.map((sample) => sample.actual);
  const maxValue = Math.max(...actualValues);
  const minValue = Math.min(baselineValue, ...actualValues);
  return maxValue - minValue;
};

export const detectStepSteadyState = ({
  samples,
  stepStartedAt,
  baselineDurationMs = 350,
  steadyWindowMs = 900,
  minimumSettledSamples = 6
}: StepSteadyStateInput): StepSteadyStateResult => {
  const { timeDomain, baselineSamples, postStepSamples } = buildStepResponseTimeline(
    samples,
    stepStartedAt,
    baselineDurationMs
  );

  if (baselineSamples.length < 2) {
    return {
      steady: false,
      elapsedMs: 0,
      observedAmplitude: 0,
      reason: "not-enough-baseline"
    };
  }

  if (postStepSamples.length < minimumSettledSamples) {
    const lastPostStepSample = postStepSamples.at(-1);
    return {
      steady: false,
      elapsedMs: lastPostStepSample
        ? timeDomain.getSampleTime(lastPostStepSample) - timeDomain.stepStartedAt
        : 0,
      observedAmplitude: 0,
      reason: "not-enough-post-step"
    };
  }

  const denoisedBaselineSamples = denoiseSamples(baselineSamples);
  const denoisedPostStepSamples = denoiseSamples(postStepSamples);
  const baselineActualValues = baselineSamples.map((sample) => sample.actual);
  const baselineNoise = standardDeviation(baselineActualValues);
  const initialValue = trimmedAverage(
    denoisedBaselineSamples.map((sample) => sample.actual)
  );
  const amplitude = observedAmplitude(initialValue, denoisedPostStepSamples);
  const sampleIntervalMs = averageSampleIntervalMs(
    postStepSamples,
    timeDomain.getSampleTime
  );
  const minimumObservationMs = Math.max(steadyWindowMs, sampleIntervalMs * 10, 900);
  const lastPostStepSample = postStepSamples.at(-1) as ParsedSample;
  const lastTimestamp = timeDomain.getSampleTime(lastPostStepSample);
  const elapsedMs = lastTimestamp - timeDomain.stepStartedAt;

  if (elapsedMs < minimumObservationMs) {
    return {
      steady: false,
      elapsedMs,
      observedAmplitude: amplitude,
      reason: "warming-up"
    };
  }

  if (!Number.isFinite(amplitude) || amplitude <= 0.2) {
    return {
      steady: false,
      elapsedMs,
      observedAmplitude: amplitude,
      reason: "too-little-motion"
    };
  }

  const recentWindowStart = lastTimestamp - steadyWindowMs;
  const recentSamples = denoisedPostStepSamples.filter(
    (sample) => timeDomain.getSampleTime(sample.sample) >= recentWindowStart
  );

  if (recentSamples.length < minimumSettledSamples) {
    return {
      steady: false,
      elapsedMs,
      observedAmplitude: amplitude,
      reason: "not-enough-recent-samples"
    };
  }

  const recentValues = recentSamples.map((sample) => sample.actual);
  const recentRawValues = recentSamples.map((sample) => sample.sample.actual);
  const recentRange = Math.max(...recentValues) - Math.min(...recentValues);
  const splitIndex = Math.max(1, Math.floor(recentValues.length / 2));
  const firstHalfAverage = trimmedAverage(recentValues.slice(0, splitIndex));
  const secondHalfAverage = trimmedAverage(recentValues.slice(splitIndex));
  const recentDrift = Math.abs(secondHalfAverage - firstHalfAverage);
  const recentNoise = standardDeviation(recentRawValues);
  const rangeThreshold = Math.max(amplitude * 0.25, recentNoise * 3, baselineNoise * 6, 0.12);
  const driftThreshold = Math.max(amplitude * 0.05, recentNoise * 0.85, baselineNoise * 3, 0.05);
  const noiseThreshold = Math.max(amplitude * 0.55, baselineNoise * 10, 0.35);
  const steady =
    recentRange <= rangeThreshold &&
    recentDrift <= driftThreshold &&
    recentNoise <= noiseThreshold;

  return {
    steady,
    elapsedMs,
    observedAmplitude: amplitude,
    reason: steady ? "steady" : "still-drifting"
  };
};

export const estimatePidFromStepResponse = ({
  samples,
  stepStartedAt,
  stepOutput,
  baselineDurationMs = 350,
  tailDurationMs = 700
}: IdentificationInput): IdentificationResult => {
  const { timeDomain, baselineSamples, postStepSamples } = buildStepResponseTimeline(
    samples,
    stepStartedAt,
    baselineDurationMs
  );

  if (baselineSamples.length + postStepSamples.length < 8) {
    throw new Error("辨识采样点不足，请延长测试时间");
  }

  if (baselineSamples.length < 2 || postStepSamples.length < 4) {
    throw new Error("无法提取足够的阶跃响应数据");
  }

  const denoisedPostStepSamples = medianDenoiseSamples(postStepSamples, 1);
  const initialValue = trimmedAverage(baselineSamples.map((sample) => sample.actual));
  const lastPostStepSample = postStepSamples.at(-1);
  const lastTimestamp = lastPostStepSample
    ? timeDomain.getSampleTime(lastPostStepSample)
    : timeDomain.stepStartedAt;
  const tailSamples = postStepSamples.filter(
    (sample) => lastTimestamp - timeDomain.getSampleTime(sample) <= tailDurationMs
  );
  const finalValue = trimmedAverage(tailSamples.map((sample) => sample.actual));

  const deltaY = finalValue - initialValue;
  if (!Number.isFinite(deltaY) || deltaY <= 0.2) {
    throw new Error("反馈变化过小，无法可靠计算 PID 初值");
  }
  if (stepOutput <= 0) {
    throw new Error("阶跃输出必须大于 0");
  }

  const processGain = deltaY / stepOutput;
  const target10 = initialValue + deltaY * 0.1;
  const target63 = initialValue + deltaY * 0.632;

  const sampleAt10 = denoisedPostStepSamples.find((sample) => sample.actual >= target10);
  const sampleAt63 = denoisedPostStepSamples.find((sample) => sample.actual >= target63);

  if (!sampleAt10 || !sampleAt63) {
    throw new Error("响应曲线未达到有效阈值，无法估算动态参数");
  }

  const t10 = timeDomain.getSampleTime(sampleAt10.sample) - timeDomain.stepStartedAt;
  const t63 = timeDomain.getSampleTime(sampleAt63.sample) - timeDomain.stepStartedAt;
  const timeConstantMs = Math.max((t63 - t10) / 0.895, 120);
  const deadTimeMs = Math.max(t10 - timeConstantMs * 0.105, 0);

  const lambdaMs = Math.max(
    deadTimeMs * CONSERVATIVE_LAMBDA_DEAD_TIME_FACTOR,
    timeConstantMs * CONSERVATIVE_LAMBDA_TIME_CONSTANT_FACTOR,
    CONSERVATIVE_LAMBDA_MIN_MS
  );
  const kp =
    (timeConstantMs + 0.5 * deadTimeMs) /
    (processGain * (lambdaMs + 0.5 * deadTimeMs));
  const tiSeconds =
    Math.max(
      ((timeConstantMs + 0.5 * deadTimeMs) / 1000) *
        CONSERVATIVE_INTEGRAL_TIME_FACTOR,
      CONSERVATIVE_INTEGRAL_TIME_MIN_SECONDS
    );
  const tdSeconds =
    ((timeConstantMs * deadTimeMs) /
      Math.max(2 * timeConstantMs + deadTimeMs, 1) /
      1000) *
    CONSERVATIVE_DERIVATIVE_TIME_FACTOR;

  return {
    recommendedPid: toPidValues(kp, tiSeconds, tdSeconds),
    method: "open-loop-step",
    stepOutput: normalizeFloatValue(stepOutput),
    initialValue: normalizeFloatValue(initialValue),
    finalValue: normalizeFloatValue(finalValue),
    processGain: normalizeFloatValue(processGain),
    deadTimeMs: Number(deadTimeMs.toFixed(0)),
    timeConstantMs: Number(timeConstantMs.toFixed(0))
  };
};
