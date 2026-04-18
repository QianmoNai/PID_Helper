import { EventEmitter } from "node:events";
import { SerialPort } from "serialport";
import type {
  CommandWriteResult,
  ConnectionSnapshot,
  ControlMode,
  ControlSnapshot,
  ParsedSample,
  ParserStats,
  PidValues,
  PidWriteResult,
  PortConfig,
  SerialTraceEntry,
  SerialPortOption,
  StoredSettings
} from "@shared/types";
import {
  formatModeCommand,
  formatOpenLoopOutputCommand,
  formatSetpointCommand
} from "@main/control-command";
import { createNoopLogger, type AppLogger } from "@main/app-logger";
import { FeedbackProtocolParser } from "@main/protocol-parser";
import { formatPidCommand } from "@main/pid-command";
import { buildProtocolFrame, frameMarkers } from "@main/protocol-frame";
import { SettingsRepository } from "@main/settings-repository";
import { MOCK_PORT_PATH } from "@shared/constants";

type ServiceEvents = {
  connection: (snapshot: ConnectionSnapshot) => void;
  control: (snapshot: ControlSnapshot) => void;
  sample: (sample: ParsedSample) => void;
  parserStats: (stats: ParserStats) => void;
  trace: (entry: SerialTraceEntry) => void;
};

type EventKey = keyof ServiceEvents;

interface PortSession {
  config: PortConfig;
  close(): Promise<void>;
  write(data: Buffer): Promise<void>;
  isOpen(): boolean;
}

const TRACE_HISTORY_LIMIT = 500;

const formatTraceText = (buffer: Buffer): string =>
  Array.from(buffer)
    .map((byte) => {
      if (byte === 0x02) {
        return "<STX>";
      }
      if (byte === 0x03) {
        return "<ETX>";
      }
      if (byte === 0x0d) {
        return "<CR>";
      }
      if (byte === 0x0a) {
        return "<LF>";
      }
      if (byte >= 0x20 && byte <= 0x7e) {
        return String.fromCharCode(byte);
      }
      return `\\x${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");

const formatTraceHex = (buffer: Buffer): string =>
  Array.from(buffer)
    .map((byte) => byte.toString(16).toUpperCase().padStart(2, "0"))
    .join(" ");

const parsePayloadFromFrame = (frame: Buffer): string | null => {
  const startIndex = frame.indexOf(frameMarkers.start);
  const endIndex = frame.lastIndexOf(frameMarkers.end);
  if (startIndex < 0 || endIndex <= startIndex) {
    return null;
  }

  const content = frame.subarray(startIndex + 1, endIndex).toString("utf8");
  const separatorIndex = content.lastIndexOf("|");
  if (separatorIndex < 0) {
    return null;
  }

  return content.slice(0, separatorIndex);
};

const clampOutput = (value: number): number => Math.min(1, Math.max(0, value));

class MockPortSession implements PortSession {
  private static readonly feedbackIntervalMs = 120;
  private static readonly openLoopDelayFrames = 2;
  private static readonly closedLoopDelayFrames = 2;
  private static readonly closedLoopPlantScale = 48;
  private static readonly closedLoopActuatorDeadzone = 0.03;
  private static readonly closedLoopFeedforwardGain = 1;
  private static readonly closedLoopFeedforwardOffset =
    MockPortSession.closedLoopActuatorDeadzone;
  private static readonly closedLoopDerivativeFilterAlpha = 0.28;
  private readonly interval: NodeJS.Timeout;
  private open = true;
  private cursor = 0;
  private mode: ControlMode = "closed";
  private openLoopOutput = 0;
  private openLoopActual = 0;
  private closedLoopSetpoint = 18;
  private closedLoopActual = 18;
  private closedLoopVelocity = 0;
  private closedLoopActuator =
    this.closedLoopSetpoint / MockPortSession.closedLoopPlantScale;
  private closedLoopIntegral = 0;
  private previousClosedLoopError = 0;
  private filteredClosedLoopDerivative = 0;
  private feedbackTimestampMs = 0;
  private pidValues: PidValues = {
    p: 1.2,
    i: 0.35,
    d: 0.08
  };
  private delayedOpenLoopOutputs = Array.from(
    { length: MockPortSession.openLoopDelayFrames + 1 },
    () => 0
  );
  private delayedClosedLoopInputs = Array.from(
    { length: MockPortSession.closedLoopDelayFrames + 1 },
    () => this.closedLoopActuator
  );

  constructor(
    public readonly config: PortConfig,
    private readonly onData: (chunk: Buffer) => void
  ) {
    this.interval = setInterval(() => {
      if (!this.open) {
        return;
      }
      this.cursor += 1;
      this.feedbackTimestampMs += MockPortSession.feedbackIntervalMs;
      const frame =
        this.mode === "open" ? this.buildOpenLoopFrame() : this.buildClosedLoopFrame();
      this.onData(frame);
    }, MockPortSession.feedbackIntervalMs);
  }

  async close(): Promise<void> {
    this.open = false;
    clearInterval(this.interval);
  }

  async write(data: Buffer): Promise<void> {
    if (!this.open) {
      throw new Error("Mock port is closed");
    }
    const payload = parsePayloadFromFrame(data);
    if (!payload) {
      throw new Error("Mock 设备收到无效命令帧");
    }

    const acknowledgement = this.applyMockCommand(payload);
    setTimeout(() => {
      if (this.open) {
        this.onData(buildProtocolFrame(`ACK;${acknowledgement}`));
      }
    }, 220);
  }

  isOpen(): boolean {
    return this.open;
  }

  private buildClosedLoopFrame(): Buffer {
    const dtSeconds = MockPortSession.feedbackIntervalMs / 1000;
    const measurementNoise =
      Math.sin(this.cursor / 3) * 0.045 + Math.sin(this.cursor / 9) * 0.02;
    const measuredActual = Math.max(0, this.closedLoopActual + measurementNoise);
    const error = this.closedLoopSetpoint - measuredActual;
    this.closedLoopIntegral = Math.min(
      120,
      Math.max(-120, this.closedLoopIntegral * 0.998 + error * dtSeconds)
    );
    const derivative = (error - this.previousClosedLoopError) / dtSeconds;
    this.filteredClosedLoopDerivative +=
      (derivative - this.filteredClosedLoopDerivative) *
      MockPortSession.closedLoopDerivativeFilterAlpha;
    this.previousClosedLoopError = error;

    const feedforward = clampOutput(
      (this.closedLoopSetpoint / MockPortSession.closedLoopPlantScale) *
        MockPortSession.closedLoopFeedforwardGain +
        MockPortSession.closedLoopFeedforwardOffset
    );
    const pTerm = this.pidValues.p * error * 0.0065;
    const iTerm = this.pidValues.i * this.closedLoopIntegral * 0.0022;
    const dTerm = this.pidValues.d * this.filteredClosedLoopDerivative * 0.00012;
    const commandInput = Math.min(1, Math.max(0, feedforward + pTerm + iTerm + dTerm));
    const effectiveInput = Math.max(
      0,
      commandInput - MockPortSession.closedLoopActuatorDeadzone
    );

    this.delayedClosedLoopInputs = [
      ...this.delayedClosedLoopInputs.slice(1),
      effectiveInput
    ];
    const delayedInput = this.delayedClosedLoopInputs[0] ?? effectiveInput;
    this.closedLoopActuator += (delayedInput - this.closedLoopActuator) * 0.42;

    const plantTarget =
      this.closedLoopActuator * MockPortSession.closedLoopPlantScale;
    const naturalFrequency = 5.1;
    const dampingRatio = 0.32;
    const acceleration =
      naturalFrequency * naturalFrequency * (plantTarget - this.closedLoopActual) -
      2 * dampingRatio * naturalFrequency * this.closedLoopVelocity;
    this.closedLoopVelocity += acceleration * dtSeconds;
    this.closedLoopActual += this.closedLoopVelocity * dtSeconds;
    this.closedLoopActual = Math.max(0, this.closedLoopActual);

    return buildProtocolFrame(
      [
        this.feedbackTimestampMs.toFixed(0),
        measuredActual.toFixed(3),
        this.closedLoopSetpoint.toFixed(3),
        effectiveInput.toFixed(3),
        error.toFixed(3),
        this.pidValues.p.toFixed(3),
        this.pidValues.i.toFixed(3),
        this.pidValues.d.toFixed(3)
      ].join(",")
    );
  }

  private buildOpenLoopFrame(): Buffer {
    this.delayedOpenLoopOutputs = [
      ...this.delayedOpenLoopOutputs.slice(1),
      this.openLoopOutput
    ];
    const delayedOutput = this.delayedOpenLoopOutputs[0] ?? 0;
    const effectiveDrive = Math.max(0, delayedOutput - 0.08);
    const virtualTarget = effectiveDrive * 45;
    const input = delayedOutput * 40;
    this.openLoopActual += (virtualTarget - this.openLoopActual) * 0.14;
    const noiseEnvelope =
      delayedOutput > 0
        ? Math.max(Math.abs(virtualTarget - this.openLoopActual) * 0.035, 0.015)
        : 0;
    const noise = delayedOutput > 0 ? Math.sin(this.cursor / 5) * noiseEnvelope : 0;
    const actual = Math.max(0, this.openLoopActual + noise);
    const error = virtualTarget - actual;

    return buildProtocolFrame(
      [
        this.feedbackTimestampMs.toFixed(0),
        actual.toFixed(3),
        virtualTarget.toFixed(3),
        input.toFixed(3),
        error.toFixed(3),
        this.pidValues.p.toFixed(3),
        this.pidValues.i.toFixed(3),
        this.pidValues.d.toFixed(3)
      ].join(",")
    );
  }

  private applyMockCommand(payload: string): string {
    if (payload.startsWith("P=")) {
      this.pidValues = this.parsePidPayload(payload);
      return "PID";
    }

    if (payload === "MODE;OPEN") {
      this.mode = "open";
      this.openLoopOutput = 0;
      this.openLoopActual = 0;
      this.delayedOpenLoopOutputs = Array.from(
        { length: MockPortSession.openLoopDelayFrames + 1 },
        () => 0
      );
      return "OPEN";
    }

    if (payload === "MODE;CLOSED") {
      this.mode = "closed";
      this.openLoopOutput = 0;
      this.openLoopActual = 0;
      this.closedLoopIntegral = 0;
      this.closedLoopVelocity = 0;
      this.closedLoopActuator = clampOutput(
        this.closedLoopSetpoint / MockPortSession.closedLoopPlantScale
      );
      this.previousClosedLoopError = 0;
      this.filteredClosedLoopDerivative = 0;
      this.delayedOpenLoopOutputs = Array.from(
        { length: MockPortSession.openLoopDelayFrames + 1 },
        () => 0
      );
      this.delayedClosedLoopInputs = Array.from(
        { length: MockPortSession.closedLoopDelayFrames + 1 },
        () => this.closedLoopActuator
      );
      return "CLOSED";
    }

    if (payload.startsWith("OUT=")) {
      const nextOutput = Number(payload.slice(4));
      if (!Number.isFinite(nextOutput)) {
        throw new Error("Mock 设备收到非法开环输出值");
      }
      this.openLoopOutput = clampOutput(nextOutput);
      return "OUT";
    }

    if (payload.startsWith("SP=")) {
      const nextSetpoint = Number(payload.slice(3));
      if (!Number.isFinite(nextSetpoint)) {
        throw new Error("Mock 设备收到非法目标值");
      }
      this.closedLoopSetpoint = nextSetpoint;
      return "SP";
    }

    throw new Error(`Mock 设备暂不支持命令: ${payload}`);
  }

  private parsePidPayload(payload: string): PidValues {
    const entries = Object.fromEntries(
      payload.split(";").map((segment) => {
        const [key, value] = segment.split("=");
        return [key, Number(value)];
      })
    );
    const nextPid = {
      p: entries.P,
      i: entries.I,
      d: entries.D
    };

    if (Object.values(nextPid).some((value) => !Number.isFinite(value))) {
      throw new Error("Mock 设备收到非法 PID 参数");
    }

    return nextPid;
  }
}

export class SerialService extends EventEmitter {
  private readonly parser = new FeedbackProtocolParser();
  private traceCursor = 0;
  private traceHistory: SerialTraceEntry[] = [];
  private controlSnapshot: ControlSnapshot = {
    mode: "closed",
    output: 0,
    message: "闭环模式待命"
  };
  private activeSession?: PortSession;
  private snapshot: ConnectionSnapshot = {
    state: "disconnected",
    message: "尚未连接串口",
    writable: false
  };
  private lastConfig?: PortConfig;
  private pendingAck?:
    | {
        expectedCommand: string;
        successMessage: string;
        resolve: (result: CommandWriteResult) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;

  constructor(
    private readonly settingsRepository: SettingsRepository,
    private readonly logger: AppLogger = createNoopLogger()
  ) {
    super();
  }

  override on<K extends EventKey>(event: K, listener: ServiceEvents[K]): this {
    return super.on(event, listener);
  }

  async getSettings(): Promise<StoredSettings> {
    const settings = await this.settingsRepository.load();
    if (settings.recentConnection) {
      this.lastConfig = settings.recentConnection;
    }
    return settings;
  }

  getConnectionSnapshot(): ConnectionSnapshot {
    return { ...this.snapshot };
  }

  getControlSnapshot(): ControlSnapshot {
    return { ...this.controlSnapshot };
  }

  getTraceHistory(): SerialTraceEntry[] {
    return this.traceHistory.map((entry) => ({ ...entry }));
  }

  async listPorts(): Promise<SerialPortOption[]> {
    const ports = await SerialPort.list();
    const mapped = ports.map((port) => ({
      path: port.path,
      manufacturer: port.manufacturer,
      friendlyName: port.friendlyName ?? port.path
    }));

    return [
      {
        path: MOCK_PORT_PATH,
        friendlyName: "Mock Replay Device",
        manufacturer: "Built-in",
        mock: true
      },
      ...mapped
    ];
  }

  async openConnection(config: PortConfig, reconnect = false): Promise<ConnectionSnapshot> {
    if (this.activeSession) {
      this.logger.info("serial.connection", "打开新连接前关闭已有连接", {
        currentPath: this.activeSession.config.path,
        nextPath: config.path
      });
      await this.closeConnection();
    }

    this.parser.reset();
    this.emitControl({
      mode: "closed",
      output: 0,
      message: reconnect ? "重新连接完成后将回到闭环待命" : "闭环模式待命",
      updatedAt: Date.now()
    });
    this.lastConfig = config;
    this.emitConnection({
      state: reconnect ? "reconnecting" : "connecting",
      message: reconnect ? "正在重新连接..." : "正在连接串口...",
      writable: false,
      config
    });
    this.logger.info("serial.connection", reconnect ? "开始重连串口" : "开始连接串口", {
      reconnect,
      config
    });

    try {
      const session =
        config.path === MOCK_PORT_PATH
          ? new MockPortSession(config, (chunk) => this.handleData(chunk))
          : await this.createRealSession(config);

      this.activeSession = session;
      await this.settingsRepository.saveRecentConnection(config);
      this.emitConnection({
        state: "connected",
        message: `已连接 ${config.path}`,
        writable: true,
        config
      });
      this.logger.info("serial.connection", "串口连接成功", {
        path: config.path,
        mock: config.path === MOCK_PORT_PATH
      });
      return this.getConnectionSnapshot();
    } catch (error) {
      const message = error instanceof Error ? error.message : "串口连接失败";
      this.emitConnection({
        state: "failed",
        message,
        writable: false,
        config
      });
      this.logger.error("serial.connection", "串口连接失败", {
        config,
        error
      });
      return this.getConnectionSnapshot();
    }
  }

  async closeConnection(reason = "串口已关闭"): Promise<ConnectionSnapshot> {
    this.clearPendingAck(new Error("连接已关闭"));

    if (this.activeSession) {
      const closingSession = this.activeSession;
      this.activeSession = undefined;
      await closingSession.close();
    }

    this.parser.flushIncomplete();
    this.emit("parserStats", this.parser.getStats());
    this.logger.info("serial.connection", "串口连接已关闭", {
      reason,
      lastConfig: this.lastConfig
    });
    this.emitControl({
      mode: "closed",
      output: 0,
      message: "串口已关闭，已退出开环控制",
      updatedAt: Date.now()
    });
    this.emitConnection({
      state: "disconnected",
      message: reason,
      writable: false,
      config: this.lastConfig
    });
    return this.getConnectionSnapshot();
  }

  async reconnect(): Promise<ConnectionSnapshot> {
    if (!this.lastConfig) {
      this.emitConnection({
        state: "failed",
        message: "没有可重连的串口配置",
        writable: false
      });
      this.logger.warn("serial.connection", "请求重连但没有历史串口配置");
      return this.getConnectionSnapshot();
    }
    return this.openConnection(this.lastConfig, true);
  }

  async writePid(pid: PidValues): Promise<PidWriteResult> {
    const payload = formatPidCommand(pid);
    return this.sendCommand(payload, {
      traceLabel: "TX PID",
      expectedAck: "PID",
      successMessage: "设备已确认 PID 参数",
      onResolve: () => {
        return this.settingsRepository.saveLastAppliedPid(pid);
      }
    }) as Promise<PidWriteResult>;
  }

  async setControlMode(mode: ControlMode): Promise<CommandWriteResult> {
    return this.sendCommand(formatModeCommand(mode), {
      traceLabel: "TX 控制模式",
      expectedAck: mode === "open" ? "OPEN" : "CLOSED",
      successMessage: mode === "open" ? "设备已进入开环模式" : "设备已恢复闭环模式",
      onResolve: (result) => {
        this.emitControl({
          mode,
          output: 0,
          message: result.message,
          updatedAt: result.acknowledgedAt ?? Date.now()
        });
      }
    });
  }

  async setOpenLoopOutput(value: number): Promise<CommandWriteResult> {
    if (this.controlSnapshot.mode !== "open") {
      throw new Error("当前未处于开环模式，无法设置固定输出");
    }

    const nextOutput = clampOutput(value);
    return this.sendCommand(formatOpenLoopOutputCommand(nextOutput), {
      traceLabel: "TX 开环输出",
      expectedAck: "OUT",
      successMessage: `设备已应用固定输出 ${nextOutput.toFixed(3)}`,
      onResolve: (result) => {
        this.emitControl({
          mode: "open",
          output: nextOutput,
          message: result.message,
          updatedAt: result.acknowledgedAt ?? Date.now()
        });
      }
    });
  }

  async setSetpoint(value: number): Promise<CommandWriteResult> {
    if (this.controlSnapshot.mode !== "closed") {
      throw new Error("当前未处于闭环模式，无法设置目标值");
    }

    return this.sendCommand(formatSetpointCommand(value), {
      traceLabel: "TX 目标值",
      expectedAck: "SP",
      successMessage: `设备已应用目标值 ${value.toFixed(3)}`,
      onResolve: (result) => {
        this.emitControl({
          mode: "closed",
          output: this.controlSnapshot.output,
          message: result.message,
          updatedAt: result.acknowledgedAt ?? Date.now()
        });
      }
    });
  }

  private async createRealSession(config: PortConfig): Promise<PortSession> {
    const port = new SerialPort({
      path: config.path,
      baudRate: config.baudRate,
      dataBits: config.dataBits,
      stopBits: config.stopBits,
      parity: config.parity,
      autoOpen: false
    });

    await new Promise<void>((resolve, reject) => {
      port.open((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

    port.on("data", (chunk: Buffer) => this.handleData(chunk));
    port.on("close", () => {
      this.logger.warn("serial.connection", "串口连接被底层关闭", {
        path: config.path
      });
      if (this.activeSession?.config.path === config.path) {
        void this.closeConnection("串口已断开");
      }
    });
    port.on("error", (error) => {
      this.logger.error("serial.connection", "串口底层报错", {
        path: config.path,
        error
      });
      this.emitConnection({
        state: "failed",
        message: error.message,
        writable: false,
        config
      });
      this.clearPendingAck(error);
    });

    return {
      config,
      close: () =>
        new Promise<void>((resolve, reject) => {
          if (!port.isOpen) {
            resolve();
            return;
          }
          port.close((error) => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          });
        }),
      write: (data) =>
        new Promise<void>((resolve, reject) => {
          port.write(data, (error) => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          });
        }),
      isOpen: () => port.isOpen
    };
  }

  private handleData(chunk: Buffer): void {
    this.recordTrace("rx", chunk, "RX 分片");
    const previousStats = this.parser.getStats();
    const result = this.parser.push(chunk);
    if (
      result.stats.anomalyCount > previousStats.anomalyCount ||
      result.stats.truncatedFrames > previousStats.truncatedFrames ||
      result.stats.discardedBytes > previousStats.discardedBytes
    ) {
      this.logger.warn("serial.parser", "检测到串口解析异常", {
        previousStats,
        nextStats: result.stats,
        chunkText: formatTraceText(chunk),
        chunkHex: formatTraceHex(chunk)
      });
    }
    for (const sample of result.samples) {
      this.emit("sample", sample);
    }
    this.emit("parserStats", result.stats);

    for (const ack of result.acknowledgements) {
      if (this.pendingAck && ack.command === this.pendingAck.expectedCommand) {
        this.logger.info("serial.command", "收到匹配的设备 ACK", {
          command: ack.command
        });
        this.pendingAck.resolve({
          ok: true,
          message: this.pendingAck.successMessage,
          acknowledgedAt: Date.now()
        });
        continue;
      }

      this.logger.warn("serial.command", "收到未匹配的设备 ACK", {
        command: ack.command,
        pendingCommand: this.pendingAck?.expectedCommand
      });
    }
  }

  private clearPendingAck(error: Error): void {
    if (!this.pendingAck) {
      return;
    }
    this.logger.warn("serial.command", "取消等待中的设备 ACK", {
      expectedCommand: this.pendingAck.expectedCommand,
      error
    });
    clearTimeout(this.pendingAck.timer);
    this.pendingAck.reject(error);
    this.pendingAck = undefined;
  }

  private emitConnection(snapshot: ConnectionSnapshot): void {
    this.snapshot = snapshot;
    this.emit("connection", { ...snapshot });
  }

  private emitControl(snapshot: ControlSnapshot): void {
    this.controlSnapshot = snapshot;
    this.emit("control", { ...snapshot });
  }

  private recordTrace(direction: "rx" | "tx", buffer: Buffer, label: string): void {
    const entry: SerialTraceEntry = {
      id: `trace-${Date.now()}-${this.traceCursor}`,
      direction,
      label,
      text: formatTraceText(buffer),
      hex: formatTraceHex(buffer),
      byteLength: buffer.length,
      recordedAt: Date.now()
    };

    this.traceCursor += 1;
    this.traceHistory = [...this.traceHistory, entry].slice(-TRACE_HISTORY_LIMIT);
    this.emit("trace", entry);
  }

  private async sendCommand(
    payload: Buffer,
    options: {
      traceLabel: string;
      expectedAck: string;
      successMessage: string;
      onResolve?: (result: CommandWriteResult) => void | Promise<void>;
    }
  ): Promise<CommandWriteResult> {
    if (!this.activeSession || !this.activeSession.isOpen()) {
      this.logger.warn("serial.command", "串口未连接时尝试发送命令", {
        traceLabel: options.traceLabel
      });
      throw new Error("串口未连接");
    }
    if (this.pendingAck) {
      this.logger.warn("serial.command", "已有待确认命令时再次发送命令", {
        traceLabel: options.traceLabel,
        expectedCommand: this.pendingAck.expectedCommand
      });
      throw new Error("已有待确认的串口命令正在执行");
    }

    const session = this.activeSession;
    const payloadText = parsePayloadFromFrame(payload) ?? payload.toString("utf8");
    this.recordTrace("tx", payload, options.traceLabel);
    this.logger.info("serial.command", "发送串口命令", {
      traceLabel: options.traceLabel,
      expectedAck: options.expectedAck,
      payload: payloadText,
      path: session.config.path
    });

    return new Promise<CommandWriteResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAck = undefined;
        this.logger.error("serial.command", "等待设备 ACK 超时", {
          traceLabel: options.traceLabel,
          expectedAck: options.expectedAck,
          payload: payloadText,
          path: session.config.path
        });
        reject(new Error("等待设备 ACK 超时"));
      }, 1500);

      this.pendingAck = {
        expectedCommand: options.expectedAck,
        successMessage: options.successMessage,
        resolve: (result) => {
          clearTimeout(timer);
          this.pendingAck = undefined;
          this.logger.info("serial.command", "串口命令执行完成", {
            traceLabel: options.traceLabel,
            expectedAck: options.expectedAck,
            payload: payloadText,
            path: session.config.path,
            result
          });
          void Promise.resolve(options.onResolve?.(result))
            .then(() => {
              resolve(result);
            })
            .catch((error) => {
              this.logger.error("serial.command", "串口命令后处理失败", {
                traceLabel: options.traceLabel,
                expectedAck: options.expectedAck,
                payload: payloadText,
                path: session.config.path,
                error
              });
              reject(
                error instanceof Error ? error : new Error("串口命令后处理失败")
              );
            });
        },
        reject: (error) => {
          clearTimeout(timer);
          this.pendingAck = undefined;
          this.logger.error("serial.command", "串口命令执行失败", {
            traceLabel: options.traceLabel,
            expectedAck: options.expectedAck,
            payload: payloadText,
            path: session.config.path,
            error
          });
          reject(error);
        },
        timer
      };

      void session.write(payload).catch((error) => {
        if (this.pendingAck?.timer !== timer) {
          return;
        }
        this.logger.error("serial.command", "串口命令写入失败", {
          traceLabel: options.traceLabel,
          expectedAck: options.expectedAck,
          payload: payloadText,
          path: session.config.path,
          error
        });
        this.pendingAck.reject(
          error instanceof Error ? error : new Error("串口命令写入失败")
        );
      });
    });
  }
}
