import type { ApplicationMode, ControlMode } from "@shared/types";
import {
  buildApplicationModeControlCommandFrame,
  buildModeControlCommandFrame,
  buildOpenLoopOutputControlCommandFrame,
  buildSetpointControlCommandFrame
} from "@shared/control-protocol";
import { FLOAT_PROTOCOL_APPLICATION_MODE } from "@shared/float-protocol";

const clampOutput = (value: number): number => Math.min(1, Math.max(0, value));

export const formatModeCommandPayload = (mode: ControlMode): number =>
  mode === "open" ? 1 : 0;

export const formatModeCommand = (mode: ControlMode, sequence: number): Buffer =>
  buildModeControlCommandFrame(mode, sequence);

export const formatOpenLoopOutputPayload = (value: number): number => clampOutput(value);

export const formatOpenLoopOutputCommand = (value: number, sequence: number): Buffer =>
  buildOpenLoopOutputControlCommandFrame(formatOpenLoopOutputPayload(value), sequence);

export const formatSetpointPayload = (value: number): number => value;

export const formatSetpointCommand = (value: number, sequence: number): Buffer =>
  buildSetpointControlCommandFrame(formatSetpointPayload(value), sequence);

export const formatApplicationModeCommandPayload = (mode: ApplicationMode): number =>
  FLOAT_PROTOCOL_APPLICATION_MODE[mode];

export const formatApplicationModeCommand = (
  mode: ApplicationMode,
  sequence: number
): Buffer => buildApplicationModeControlCommandFrame(mode, sequence);
