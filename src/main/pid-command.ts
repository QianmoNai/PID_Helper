import type { PidValues } from "@shared/types";
import { buildPidControlCommandFrame } from "@shared/control-protocol";

export const formatPidCommandPayload = (pid: PidValues): [number, number, number] => [
  pid.p,
  pid.i,
  pid.d
];

export const formatPidCommand = (pid: PidValues, sequence: number): Buffer =>
  buildPidControlCommandFrame(pid, sequence);
