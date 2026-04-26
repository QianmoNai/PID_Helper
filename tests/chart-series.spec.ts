import { describe, expect, it } from "vitest";
import { buildChartSeries, didSampleWindowChange } from "@shared/chart-series";
import type { ParsedSample } from "@shared/types";

const buildSample = (receivedAt: number): ParsedSample => ({
  sampleTimestampMs: receivedAt,
  target: receivedAt,
  actual: receivedAt + 1,
  input: receivedAt + 2,
  error: receivedAt + 3,
  receivedAt
});

describe("chart-series", () => {
  it("keeps all points when the sample count is already within the render limit", () => {
    const samples = [buildSample(100), buildSample(200), buildSample(300)];

    expect(buildChartSeries(samples, 5)).toEqual([
      { timestamp: 100, target: 100, actual: 101, input: 102, error: 103 },
      { timestamp: 200, target: 200, actual: 201, input: 202, error: 203 },
      { timestamp: 300, target: 300, actual: 301, input: 302, error: 303 }
    ]);
  });

  it("downsamples long windows while preserving the first and last sample", () => {
    const samples = Array.from({ length: 10 }, (_, index) => buildSample((index + 1) * 100));

    const chartSeries = buildChartSeries(samples, 4);

    expect(chartSeries).toHaveLength(4);
    expect(chartSeries[0]?.timestamp).toBe(100);
    expect(chartSeries.at(-1)?.timestamp).toBe(1_000);
    expect(chartSeries.map((entry) => entry.timestamp)).toEqual([100, 400, 700, 1_000]);
  });

  it("detects whether the visible sample window actually changed", () => {
    const current = [buildSample(100), buildSample(200), buildSample(300)];

    expect(
      didSampleWindowChange(current, [buildSample(100), buildSample(200), buildSample(300)])
    ).toBe(false);
    expect(
      didSampleWindowChange(current, [buildSample(200), buildSample(300), buildSample(400)])
    ).toBe(true);
  });
});
