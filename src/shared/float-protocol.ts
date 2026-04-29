import type {
  ApplicationMode,
  ControlMode,
  ParsedSample,
  PidValues,
  AckFrameData
} from "@shared/types";
import { formatFloatValue, normalizeFloatValue } from "@shared/float-utils";

export const FLOAT_BYTE_LENGTH = 4;
export const FLOAT_FRAME_TAIL_BITS = 0x7f800000;
export const FLOAT_FRAME_TAIL = Buffer.from([0x00, 0x00, 0x80, 0x7f]);
export const FLOAT_PROTOCOL_COMMAND_TAG = -4096;
export const FLOAT_PROTOCOL_TELEMETRY_FIELD_COUNT = 8;
export const FLOAT_PROTOCOL_IMAGE_PREFRAME_BYTES = 7 * FLOAT_BYTE_LENGTH;

export const FLOAT_PROTOCOL_STATUS = {
  fail: 0,
  ok: 1
} as const;

export const FLOAT_PROTOCOL_MODE = {
  closed: 0,
  open: 1
} as const;

export const FLOAT_PROTOCOL_APPLICATION_MODE = {
  "speed-loop": 0,
  "position-loop": 1
} as const;

export const FLOAT_PROTOCOL_COMMAND = {
  PID: 1,
  MODE: 2,
  OUT: 3,
  SP: 4,
  APPMODE: 5
} as const;

export type FloatProtocolCommandName = keyof typeof FLOAT_PROTOCOL_COMMAND;
export type TelemetryFrameValues = readonly [
  sampleTimestampMs: number,
  actual: number,
  target: number,
  input: number,
  error: number,
  p: number,
  i: number,
  d: number
];

const commandIdLookup: Record<number, FloatProtocolCommandName> = {
  [FLOAT_PROTOCOL_COMMAND.PID]: "PID",
  [FLOAT_PROTOCOL_COMMAND.MODE]: "MODE",
  [FLOAT_PROTOCOL_COMMAND.OUT]: "OUT",
  [FLOAT_PROTOCOL_COMMAND.SP]: "SP",
  [FLOAT_PROTOCOL_COMMAND.APPMODE]: "APPMODE"
};

const roundFloat = (value: number): number => normalizeFloatValue(value);

const readFloatValues = (buffer: Buffer): number[] => {
  const values: number[] = [];

  for (let offset = 0; offset < buffer.length; offset += FLOAT_BYTE_LENGTH) {
    values.push(buffer.readFloatLE(offset));
  }

  return values;
};

export const buildFloatFrame = (values: readonly number[]): Buffer => {
  const payload = Buffer.alloc(values.length * FLOAT_BYTE_LENGTH + FLOAT_FRAME_TAIL.length);

  values.forEach((value, index) => {
    payload.writeFloatLE(value, index * FLOAT_BYTE_LENGTH);
  });
  FLOAT_FRAME_TAIL.copy(payload, values.length * FLOAT_BYTE_LENGTH);

  return payload;
};

export const buildTelemetryFrame = (values: TelemetryFrameValues): Buffer => {
  const [sampleTimestampMs, ...floatValues] = values;
  if (
    !Number.isInteger(sampleTimestampMs) ||
    sampleTimestampMs < 0 ||
    sampleTimestampMs > 0xffffffff
  ) {
    throw new Error("Telemetry timestamp_ms 必须是 uint32");
  }
  if (floatValues.some((value) => !Number.isFinite(value))) {
    throw new Error("Telemetry float 字段必须是有限数值");
  }

  const payload = Buffer.alloc(
    FLOAT_PROTOCOL_TELEMETRY_FIELD_COUNT * FLOAT_BYTE_LENGTH + FLOAT_FRAME_TAIL.length
  );
  payload.writeUInt32LE(sampleTimestampMs, 0);
  floatValues.forEach((value, index) => {
    payload.writeFloatLE(value, (index + 1) * FLOAT_BYTE_LENGTH);
  });
  FLOAT_FRAME_TAIL.copy(payload, FLOAT_PROTOCOL_TELEMETRY_FIELD_COUNT * FLOAT_BYTE_LENGTH);

  return payload;
};

export const buildCommandFrame = (
  command: FloatProtocolCommandName,
  args: readonly [number, number, number]
): Buffer =>
  buildFloatFrame([
    FLOAT_PROTOCOL_COMMAND_TAG,
    FLOAT_PROTOCOL_COMMAND[command],
    args[0],
    args[1],
    args[2]
  ]);

export const buildAckFrame = (
  command: FloatProtocolCommandName,
  ok = true,
  value = 0,
  sequence = 0
): Buffer =>
  buildFloatFrame([
    FLOAT_PROTOCOL_COMMAND[command],
    ok ? FLOAT_PROTOCOL_STATUS.ok : FLOAT_PROTOCOL_STATUS.fail,
    value,
    sequence
  ]);

export const parseCommandFrame = (
  frame: Buffer
):
  | {
      command: FloatProtocolCommandName;
      args: [number, number, number];
    }
  | null => {
  if (frame.length !== 5 * FLOAT_BYTE_LENGTH) {
    return null;
  }

  const values = readFloatValues(frame);
  if (values[0] !== FLOAT_PROTOCOL_COMMAND_TAG) {
    return null;
  }

  const command = commandIdLookup[Math.round(values[1])];
  if (!command) {
    return null;
  }

  return {
    command,
    args: [values[2], values[3], values[4]]
  };
};

export const parseAckFrame = (frame: Buffer): AckFrameData | null => {
  if (frame.length !== 4 * FLOAT_BYTE_LENGTH) {
    return null;
  }

  const values = readFloatValues(frame);
  const commandId = values[0];
  const rawStatusCode = values[1];
  const rawSequence = values[3];

  if (!Number.isInteger(commandId) || !Number.isInteger(rawStatusCode) || !Number.isInteger(rawSequence)) {
    return null;
  }

  const command = commandIdLookup[commandId];
  if (!command) {
    return null;
  }

  const statusCode = rawStatusCode;
  const sequence = rawSequence;

  if (
    statusCode !== FLOAT_PROTOCOL_STATUS.ok &&
    statusCode !== FLOAT_PROTOCOL_STATUS.fail
  ) {
    return null;
  }

  if (!Number.isInteger(sequence) || sequence < 0 || sequence > 0xff) {
    return null;
  }

  return {
    kind: "ack",
    command,
    ok: statusCode === FLOAT_PROTOCOL_STATUS.ok,
    value: roundFloat(values[2]),
    sequence
  };
};

export const parseTelemetryFrame = (
  frame: Buffer,
  receivedAt: number
): ParsedSample | null => {
  if (
    frame.length !== FLOAT_PROTOCOL_TELEMETRY_FIELD_COUNT * FLOAT_BYTE_LENGTH ||
    frame.length % FLOAT_BYTE_LENGTH !== 0
  ) {
    return null;
  }

  const sampleTimestampMs = frame.readUInt32LE(0);
  const actual = frame.readFloatLE(4);
  const target = frame.readFloatLE(8);
  const input = frame.readFloatLE(12);
  const error = frame.readFloatLE(16);
  const p = frame.readFloatLE(20);
  const i = frame.readFloatLE(24);
  const d = frame.readFloatLE(28);

  if ([actual, target, input, error, p, i, d].some((value) => !Number.isFinite(value))) {
    return null;
  }

  return {
    sampleTimestampMs,
    target: roundFloat(target),
    actual: roundFloat(actual),
    input: roundFloat(input),
    error: roundFloat(error),
    reportedPid: {
      p: roundFloat(p),
      i: roundFloat(i),
      d: roundFloat(d)
    },
    receivedAt
  };
};

export const parseImagePrefFrame = (
  frame: Buffer
):
  | {
      imageId: number;
      imageSize: number;
      imageWidth: number;
      imageHeight: number;
      imageFormat: number;
    }
  | null => {
  if (frame.length !== 5 * FLOAT_BYTE_LENGTH) {
    return null;
  }

  const imageSize = frame.readUInt32LE(4);
  return {
    imageId: frame.readInt32LE(0),
    imageSize,
    imageWidth: frame.readInt32LE(8),
    imageHeight: frame.readInt32LE(12),
    imageFormat: frame.readInt32LE(16)
  };
};

export const describeCommandFrame = (frame: Buffer): string => {
  const parsed = parseCommandFrame(frame);
  if (!parsed) {
    return Array.from(frame)
      .map((byte) => byte.toString(16).toUpperCase().padStart(2, "0"))
      .join(" ");
  }

  if (parsed.command === "PID") {
    return `CMD PID ${formatFloatValue(parsed.args[0])} / ${formatFloatValue(parsed.args[1])} / ${formatFloatValue(parsed.args[2])}`;
  }

  if (parsed.command === "MODE") {
    return `CMD MODE ${Math.round(parsed.args[0]) === FLOAT_PROTOCOL_MODE.open ? "OPEN" : "CLOSED"}`;
  }

  if (parsed.command === "OUT") {
    return `CMD OUT ${formatFloatValue(parsed.args[0])}`;
  }

  if (parsed.command === "SP") {
    return `CMD SP ${formatFloatValue(parsed.args[0])}`;
  }

  return `CMD APPMODE ${
    Math.round(parsed.args[0]) === FLOAT_PROTOCOL_APPLICATION_MODE["position-loop"]
      ? "POSITION_LOOP"
      : "SPEED_LOOP"
  }`;
};

export const buildPidCommandFrame = (pid: PidValues): Buffer =>
  buildCommandFrame("PID", [pid.p, pid.i, pid.d]);

export const buildModeCommandFrame = (mode: ControlMode): Buffer =>
  buildCommandFrame("MODE", [mode === "open" ? FLOAT_PROTOCOL_MODE.open : FLOAT_PROTOCOL_MODE.closed, 0, 0]);

export const buildOpenLoopOutputCommandFrame = (value: number): Buffer =>
  buildCommandFrame("OUT", [value, 0, 0]);

export const buildSetpointCommandFrame = (value: number): Buffer =>
  buildCommandFrame("SP", [value, 0, 0]);

export const buildApplicationModeCommandFrame = (mode: ApplicationMode): Buffer =>
  buildCommandFrame("APPMODE", [FLOAT_PROTOCOL_APPLICATION_MODE[mode], 0, 0]);
