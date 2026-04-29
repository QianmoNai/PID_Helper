import type { ApplicationMode, ControlMode, PidValues } from "@shared/types";
import {
  FLOAT_PROTOCOL_APPLICATION_MODE,
  FLOAT_PROTOCOL_COMMAND,
  FLOAT_PROTOCOL_MODE,
  type FloatProtocolCommandName
} from "@shared/float-protocol";

export const CONTROL_FRAME_HEADER = Buffer.from([0xaa, 0x55]);
export const CONTROL_FRAME_HEADER_BYTES = CONTROL_FRAME_HEADER.length;
export const CONTROL_FRAME_ARG_COUNT = 3;
export const CONTROL_FRAME_ARG_BYTES = CONTROL_FRAME_ARG_COUNT * 4;
export const CONTROL_FRAME_CHECKSUM_BYTES = 1;
export const CONTROL_FRAME_BYTE_LENGTH =
  CONTROL_FRAME_HEADER_BYTES + 1 + 1 + CONTROL_FRAME_ARG_BYTES + CONTROL_FRAME_CHECKSUM_BYTES;

const CONTROL_FRAME_COMMAND_OFFSET = CONTROL_FRAME_HEADER_BYTES;
const CONTROL_FRAME_SEQUENCE_OFFSET = CONTROL_FRAME_COMMAND_OFFSET + 1;
const CONTROL_FRAME_ARG0_OFFSET = CONTROL_FRAME_SEQUENCE_OFFSET + 1;
const CONTROL_FRAME_CHECKSUM_OFFSET = CONTROL_FRAME_BYTE_LENGTH - 1;

const commandIdLookup: Record<number, FloatProtocolCommandName> = {
  [FLOAT_PROTOCOL_COMMAND.PID]: "PID",
  [FLOAT_PROTOCOL_COMMAND.MODE]: "MODE",
  [FLOAT_PROTOCOL_COMMAND.OUT]: "OUT",
  [FLOAT_PROTOCOL_COMMAND.SP]: "SP",
  [FLOAT_PROTOCOL_COMMAND.APPMODE]: "APPMODE"
};

const clampSequence = (sequence: number): number => sequence & 0xff;

const calculateChecksum = (buffer: Buffer): number => {
  let sum = 0;

  for (let index = 0; index < CONTROL_FRAME_CHECKSUM_OFFSET; index += 1) {
    sum = (sum + buffer[index]) & 0xff;
  }

  return sum;
};

export const buildControlCommandFrame = (
  command: FloatProtocolCommandName,
  args: readonly [number, number, number],
  sequence: number
): Buffer => {
  if (args.some((value) => !Number.isFinite(value))) {
    throw new Error("控制命令参数必须是有限浮点数");
  }

  const payload = Buffer.alloc(CONTROL_FRAME_BYTE_LENGTH);

  CONTROL_FRAME_HEADER.copy(payload, 0);
  payload.writeUInt8(FLOAT_PROTOCOL_COMMAND[command], CONTROL_FRAME_COMMAND_OFFSET);
  payload.writeUInt8(clampSequence(sequence), CONTROL_FRAME_SEQUENCE_OFFSET);
  payload.writeFloatLE(args[0], CONTROL_FRAME_ARG0_OFFSET);
  payload.writeFloatLE(args[1], CONTROL_FRAME_ARG0_OFFSET + 4);
  payload.writeFloatLE(args[2], CONTROL_FRAME_ARG0_OFFSET + 8);
  payload.writeUInt8(calculateChecksum(payload), CONTROL_FRAME_CHECKSUM_OFFSET);

  return payload;
};

export const parseControlCommandFrame = (
  frame: Buffer
):
  | {
      command: FloatProtocolCommandName;
      sequence: number;
      args: [number, number, number];
    }
  | null => {
  if (frame.length !== CONTROL_FRAME_BYTE_LENGTH) {
    return null;
  }

  if (!frame.subarray(0, CONTROL_FRAME_HEADER_BYTES).equals(CONTROL_FRAME_HEADER)) {
    return null;
  }

  if (calculateChecksum(frame) !== frame.readUInt8(CONTROL_FRAME_CHECKSUM_OFFSET)) {
    return null;
  }

  const command = commandIdLookup[frame.readUInt8(CONTROL_FRAME_COMMAND_OFFSET)];
  if (!command) {
    return null;
  }

  const args: [number, number, number] = [
    frame.readFloatLE(CONTROL_FRAME_ARG0_OFFSET),
    frame.readFloatLE(CONTROL_FRAME_ARG0_OFFSET + 4),
    frame.readFloatLE(CONTROL_FRAME_ARG0_OFFSET + 8)
  ];

  if (args.some((value) => !Number.isFinite(value))) {
    return null;
  }

  return {
    command,
    sequence: frame.readUInt8(CONTROL_FRAME_SEQUENCE_OFFSET),
    args
  };
};

export const describeControlCommandFrame = (frame: Buffer): string => {
  const parsed = parseControlCommandFrame(frame);
  if (!parsed) {
    return Array.from(frame)
      .map((byte) => byte.toString(16).toUpperCase().padStart(2, "0"))
      .join(" ");
  }

  const sequenceText = `#${parsed.sequence}`;

  if (parsed.command === "PID") {
    return `CMD PID ${sequenceText} ${parsed.args[0].toFixed(6)} / ${parsed.args[1].toFixed(6)} / ${parsed.args[2].toFixed(6)}`;
  }

  if (parsed.command === "MODE") {
    return `CMD MODE ${sequenceText} ${
      Math.round(parsed.args[0]) === FLOAT_PROTOCOL_MODE.open ? "OPEN" : "CLOSED"
    }`;
  }

  if (parsed.command === "OUT") {
    return `CMD OUT ${sequenceText} ${parsed.args[0].toFixed(6)}`;
  }

  if (parsed.command === "SP") {
    return `CMD SP ${sequenceText} ${parsed.args[0].toFixed(6)}`;
  }

  return `CMD APPMODE ${sequenceText} ${
    Math.round(parsed.args[0]) === FLOAT_PROTOCOL_APPLICATION_MODE["position-loop"]
      ? "POSITION_LOOP"
      : "SPEED_LOOP"
  }`;
};

export const buildPidControlCommandFrame = (
  pid: PidValues,
  sequence: number
): Buffer => buildControlCommandFrame("PID", [pid.p, pid.i, pid.d], sequence);

export const buildModeControlCommandFrame = (
  mode: ControlMode,
  sequence: number
): Buffer =>
  buildControlCommandFrame(
    "MODE",
    [mode === "open" ? FLOAT_PROTOCOL_MODE.open : FLOAT_PROTOCOL_MODE.closed, 0, 0],
    sequence
  );

export const buildOpenLoopOutputControlCommandFrame = (
  value: number,
  sequence: number
): Buffer => buildControlCommandFrame("OUT", [value, 0, 0], sequence);

export const buildSetpointControlCommandFrame = (
  value: number,
  sequence: number
): Buffer => buildControlCommandFrame("SP", [value, 0, 0], sequence);

export const buildApplicationModeControlCommandFrame = (
  mode: ApplicationMode,
  sequence: number
): Buffer =>
  buildControlCommandFrame(
    "APPMODE",
    [FLOAT_PROTOCOL_APPLICATION_MODE[mode], 0, 0],
    sequence
  );
