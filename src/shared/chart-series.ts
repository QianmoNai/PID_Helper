import { CHART_RENDER_MAX_POINTS } from "@shared/constants";
import type { ParsedSample } from "@shared/types";

export interface ChartSamplePoint {
  timestamp: number;
  target: number;
  actual: number;
  input: number;
  error: number;
}

const toChartPoint = (sample: ParsedSample): ChartSamplePoint => ({
  timestamp: sample.receivedAt,
  target: sample.target,
  actual: sample.actual,
  input: sample.input,
  error: sample.error
});

export const buildChartSeries = (
  samples: ParsedSample[],
  maxPoints = CHART_RENDER_MAX_POINTS
): ChartSamplePoint[] => {
  if (samples.length === 0 || maxPoints <= 0) {
    return [];
  }

  if (samples.length <= maxPoints) {
    return samples.map(toChartPoint);
  }

  const lastIndex = samples.length - 1;
  const stepCount = Math.min(maxPoints, samples.length);
  const chartPoints: ChartSamplePoint[] = [];
  let previousIndex = -1;

  for (let offset = 0; offset < stepCount; offset += 1) {
    const sampleIndex = Math.round((offset * lastIndex) / (stepCount - 1));
    if (sampleIndex === previousIndex) {
      continue;
    }

    chartPoints.push(toChartPoint(samples[sampleIndex]!));
    previousIndex = sampleIndex;
  }

  return chartPoints;
};

export const didSampleWindowChange = (
  previousSamples: ParsedSample[],
  nextSamples: ParsedSample[]
): boolean => {
  if (previousSamples.length !== nextSamples.length) {
    return true;
  }

  return (
    previousSamples[0]?.receivedAt !== nextSamples[0]?.receivedAt ||
    previousSamples.at(-1)?.receivedAt !== nextSamples.at(-1)?.receivedAt
  );
};
