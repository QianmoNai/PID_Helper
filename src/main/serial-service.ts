import { EventEmitter } from "node:events";
import { SerialPort } from "serialport";
import type {
  ConnectionSnapshot,
  ParsedSample,
  ParserStats,
  PidValues,
  PidWriteResult,
  PortConfig,
  SerialTraceEntry,
  SerialPortOption,
  StoredSettings
} from "@shared/types";
import { FeedbackProtocolParser } from "@main/protocol-parser";
import { formatPidCommand } from "@main/pid-command";
import { buildProtocolFrame } from "@main/protocol-frame";
import { mockReplayRecording } from "@main/mock-recording";
import { SettingsRepository } from "@main/settings-repository";
import { MOCK_PORT_PATH } from "@shared/constants";

type ServiceEvents = {
  connection: (snapshot: ConnectionSnapshot) => void;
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

class MockPortSession implements PortSession {
  private readonly interval: NodeJS.Timeout;
  private open = true;
  private cursor = 0;

  constructor(
    public readonly config: PortConfig,
    private readonly onData: (chunk: Buffer) => void
  ) {
    this.interval = setInterval(() => {
      if (!this.open) {
        return;
      }
      const sample = mockReplayRecording[this.cursor % mockReplayRecording.length];
      this.cursor += 1;
      const error = sample.target - sample.actual;
      const input = sample.target * 0.35 + error * 1.8 + Math.sin(this.cursor / 8) * 0.4;
      const frame = buildProtocolFrame(
        [
          sample.actual.toFixed(3),
          sample.target.toFixed(3),
          input.toFixed(3),
          error.toFixed(3),
          "0.000",
          "0.000",
          "0.000"
        ].join(",")
      );

      this.onData(frame);
    }, 120);
  }

  async close(): Promise<void> {
    this.open = false;
    clearInterval(this.interval);
  }

  async write(_data: Buffer): Promise<void> {
    if (!this.open) {
      throw new Error("Mock port is closed");
    }
    setTimeout(() => {
      if (this.open) {
        this.onData(buildProtocolFrame("ACK;PID"));
      }
    }, 220);
  }

  isOpen(): boolean {
    return this.open;
  }
}

export class SerialService extends EventEmitter {
  private readonly parser = new FeedbackProtocolParser();
  private traceCursor = 0;
  private traceHistory: SerialTraceEntry[] = [];
  private activeSession?: PortSession;
  private snapshot: ConnectionSnapshot = {
    state: "disconnected",
    message: "尚未连接串口",
    writable: false
  };
  private lastConfig?: PortConfig;
  private pendingAck?:
    | {
        resolve: (result: PidWriteResult) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;

  constructor(private readonly settingsRepository: SettingsRepository) {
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
      await this.closeConnection();
    }

    this.parser.reset();
    this.lastConfig = config;
    this.emitConnection({
      state: reconnect ? "reconnecting" : "connecting",
      message: reconnect ? "正在重新连接..." : "正在连接串口...",
      writable: false,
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
      return this.getConnectionSnapshot();
    } catch (error) {
      const message = error instanceof Error ? error.message : "串口连接失败";
      this.emitConnection({
        state: "failed",
        message,
        writable: false,
        config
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
      return this.getConnectionSnapshot();
    }
    return this.openConnection(this.lastConfig, true);
  }

  async writePid(pid: PidValues): Promise<PidWriteResult> {
    if (!this.activeSession || !this.activeSession.isOpen()) {
      throw new Error("串口未连接");
    }
    if (this.pendingAck) {
      throw new Error("已有待确认的 PID 参数发送任务");
    }

    const session = this.activeSession;
    const payload = formatPidCommand(pid);
    this.recordTrace("tx", payload, "TX 命令");

    return new Promise<PidWriteResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAck = undefined;
        reject(new Error("等待设备 ACK 超时"));
      }, 1500);

      this.pendingAck = {
        resolve: (result) => {
          clearTimeout(timer);
          this.pendingAck = undefined;
          void this.settingsRepository.saveLastAppliedPid(pid);
          resolve(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          this.pendingAck = undefined;
          reject(error);
        },
        timer
      };

      void session.write(payload).catch((error) => {
        if (this.pendingAck?.timer !== timer) {
          return;
        }
        this.pendingAck.reject(
          error instanceof Error ? error : new Error("PID 参数写入失败")
        );
      });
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
      if (this.activeSession?.config.path === config.path) {
        void this.closeConnection("串口已断开");
      }
    });
    port.on("error", (error) => {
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
    const result = this.parser.push(chunk);
    for (const sample of result.samples) {
      this.emit("sample", sample);
    }
    this.emit("parserStats", result.stats);

    for (const ack of result.acknowledgements) {
      if (ack.command === "PID" && this.pendingAck) {
        this.pendingAck.resolve({
          ok: true,
          message: "设备已确认 PID 参数",
          acknowledgedAt: Date.now()
        });
      }
    }
  }

  private clearPendingAck(error: Error): void {
    if (!this.pendingAck) {
      return;
    }
    clearTimeout(this.pendingAck.timer);
    this.pendingAck.reject(error);
    this.pendingAck = undefined;
  }

  private emitConnection(snapshot: ConnectionSnapshot): void {
    this.snapshot = snapshot;
    this.emit("connection", { ...snapshot });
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
}
