import { contextBridge, ipcRenderer } from "electron";
import type {
  ApplicationMode,
  CommandWriteResult,
  ConnectionSnapshot,
  ControlMode,
  ControlSnapshot,
  LogFileSnapshot,
  LogLevel,
  LogStatus,
  OptimizationPreferences,
  ParsedSample,
  ParserStats,
  PidValues,
  PidWriteResult,
  PortConfig,
  SerialTraceEntry,
  SerialPortOption,
  StoredSettings
} from "@shared/types";

const wrapSubscription = <T>(
  channel: string,
  listener: (payload: T) => void
): (() => void) => {
  const handler = (_event: unknown, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
};

const api = {
  listPorts: (): Promise<SerialPortOption[]> => ipcRenderer.invoke("serial:listPorts"),
  getSettings: (): Promise<StoredSettings> => ipcRenderer.invoke("settings:get"),
  setApplicationMode: (mode: ApplicationMode): Promise<StoredSettings> =>
    ipcRenderer.invoke("settings:setApplicationMode", mode),
  saveOptimizationPreferences: (
    preferences: OptimizationPreferences
  ): Promise<StoredSettings> =>
    ipcRenderer.invoke("settings:setOptimizationPreferences", preferences),
  setDeviceApplicationMode: (mode: ApplicationMode): Promise<CommandWriteResult> =>
    ipcRenderer.invoke("serial:setApplicationMode", mode),
  openConnection: (
    config: PortConfig,
    mode: ApplicationMode
  ): Promise<ConnectionSnapshot> =>
    ipcRenderer.invoke("serial:open", config, mode),
  closeConnection: (): Promise<ConnectionSnapshot> => ipcRenderer.invoke("serial:close"),
  reconnect: (mode: ApplicationMode): Promise<ConnectionSnapshot> =>
    ipcRenderer.invoke("serial:reconnect", mode),
  getConnectionSnapshot: (): Promise<ConnectionSnapshot> =>
    ipcRenderer.invoke("serial:getSnapshot"),
  getControlSnapshot: (): Promise<ControlSnapshot> =>
    ipcRenderer.invoke("serial:getControlSnapshot"),
  getTraceHistory: (): Promise<SerialTraceEntry[]> => ipcRenderer.invoke("serial:getTraceHistory"),
  writePid: (pid: PidValues): Promise<PidWriteResult> => ipcRenderer.invoke("serial:writePid", pid),
  setControlMode: (mode: ControlMode): Promise<CommandWriteResult> =>
    ipcRenderer.invoke("serial:setControlMode", mode),
  setOpenLoopOutput: (value: number): Promise<CommandWriteResult> =>
    ipcRenderer.invoke("serial:setOpenLoopOutput", value),
  setSetpoint: (value: number): Promise<CommandWriteResult> =>
    ipcRenderer.invoke("serial:setSetpoint", value),
  openChartWindow: (): Promise<boolean> => ipcRenderer.invoke("chart:openWindow"),
  openTraceWindow: (): Promise<boolean> => ipcRenderer.invoke("trace:openWindow"),
  openLogWindow: (): Promise<boolean> => ipcRenderer.invoke("logs:openWindow"),
  writeLog: (
    level: LogLevel,
    source: string,
    message: string,
    context?: unknown
  ): Promise<boolean> =>
    ipcRenderer.invoke("logs:write", {
      level,
      source,
      message,
      context
    }),
  getLogStatus: (): Promise<LogStatus> => ipcRenderer.invoke("logs:getStatus"),
  getLogSnapshot: (): Promise<LogFileSnapshot> => ipcRenderer.invoke("logs:getSnapshot"),
  onConnection: (listener: (payload: ConnectionSnapshot) => void): (() => void) =>
    wrapSubscription("serial:connection", listener),
  onControl: (listener: (payload: ControlSnapshot) => void): (() => void) =>
    wrapSubscription("serial:control", listener),
  onSample: (listener: (payload: ParsedSample) => void): (() => void) =>
    wrapSubscription("serial:sample", listener),
  onParserStats: (listener: (payload: ParserStats) => void): (() => void) =>
    wrapSubscription("serial:parserStats", listener),
  onTrace: (listener: (payload: SerialTraceEntry) => void): (() => void) =>
    wrapSubscription("serial:trace", listener)
};

contextBridge.exposeInMainWorld("pidApi", api);

export type PidApi = typeof api;
