const FLOAT32_SIGNIFICANT_DIGITS = 7;

export const normalizeFloatValue = (value: number): number => {
  if (!Number.isFinite(value)) {
    return value;
  }

  const float32Value = Math.fround(value);
  if (Object.is(float32Value, -0) || float32Value === 0) {
    return 0;
  }

  return Number.parseFloat(float32Value.toPrecision(FLOAT32_SIGNIFICANT_DIGITS));
};

export const clampFloatValue = (
  value: number,
  minimum = -Infinity,
  maximum = Infinity
): number => normalizeFloatValue(Math.min(maximum, Math.max(minimum, value)));

export const formatFloatValue = (value: number): string => {
  if (!Number.isFinite(value)) {
    return String(value);
  }

  const normalized = normalizeFloatValue(value);
  const directText = normalized.toString();
  if (!directText.includes("e") && !directText.includes("E")) {
    return directText;
  }

  return normalized
    .toFixed(12)
    .replace(/(\.\d*?[1-9])0+$/u, "$1")
    .replace(/\.0+$/u, "")
    .replace(/^-0$/u, "0");
};
