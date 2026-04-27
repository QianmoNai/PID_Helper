import type { IdentificationResult, ParsedSample, PidValues } from "@shared/types";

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
    p: Number(p.toFixed(3)),
    i: Number(i.toFixed(3)),
    d: Number(d.toFixed(3))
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
    stepOutput: Number(stepOutput.toFixed(3)),
    initialValue: Number(initialValue.toFixed(3)),
    finalValue: Number(finalValue.toFixed(3)),
    processGain: Number(processGain.toFixed(3)),
    deadTimeMs: Number(deadTimeMs.toFixed(0)),
    timeConstantMs: Number(timeConstantMs.toFixed(0))
  };
};
