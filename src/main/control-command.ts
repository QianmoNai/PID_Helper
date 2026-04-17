import type { ControlMode } from "@shared/types";
import { buildProtocolFrame } from "@main/protocol-frame";

const clampOutput = (value: number): number => Math.min(1, Math.max(0, value));

export const formatModeCommandPayload = (mode: ControlMode): string =>
  mode === "open" ? "MODE;OPEN" : "MODE;CLOSED";

export const formatModeCommand = (mode: ControlMode): Buffer =>
  buildProtocolFrame(formatModeCommandPayload(mode));

export const formatOpenLoopOutputPayload = (value: number): string =>
  `OUT=${clampOutput(value).toFixed(3)}`;

export const formatOpenLoopOutputCommand = (value: number): Buffer =>
  buildProtocolFrame(formatOpenLoopOutputPayload(value));

export const formatSetpointPayload = (value: number): string => `SP=${value.toFixed(3)}`;

export const formatSetpointCommand = (value: number): Buffer =>
  buildProtocolFrame(formatSetpointPayload(value));
