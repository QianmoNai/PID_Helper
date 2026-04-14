import type { PidValues } from "@shared/types";
import { buildProtocolFrame } from "@main/protocol-frame";

const formatValue = (value: number): string => value.toFixed(3);

export const formatPidCommandPayload = (pid: PidValues): string =>
  `PID;P=${formatValue(pid.p)};I=${formatValue(pid.i)};D=${formatValue(pid.d)}`;

export const formatPidCommand = (pid: PidValues): Buffer =>
  buildProtocolFrame(formatPidCommandPayload(pid));
