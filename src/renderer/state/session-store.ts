import { create } from "zustand";
import { RollingSampleBuffer } from "@shared/rolling-buffer";
import { MOCK_PORT_PATH } from "@shared/constants";
import {
  createPidSessionState,
  createSendingState,
  replaceDraftPid,
  restoreAppliedPid,
  sendDraftPid as resolveDraftSend,
  updateDraftPid
} from "@shared/pid-session";
import {
  detectStepSteadyState,
  estimatePidFromStepResponse
} from "@shared/pid-identification";
import type {
  ConnectionSnapshot,
  ControlSnapshot,
  IdentificationSession,
  ParsedSample,
  ParserStats,
  PidValues,
  PidSessionState,
  PortConfig,
  SerialPortOption
} from "@shared/types";

const rollingBuffer = new RollingSampleBuffer({
  maxPoints: 600,
  maxAgeMs: 30_000
});

const defaultConnectionConfig: PortConfig = {
  path: MOCK_PORT_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: "none"
};

const defaultParserStats: ParserStats = {
  validFrames: 0,
  anomalyCount: 0,
  truncatedFrames: 0,
  discardedBytes: 0
};

const defaultConnection: ConnectionSnapshot = {
  state: "disconnected",
  message: "尚未连接串口",
  writable: false
};

const defaultControl: ControlSnapshot = {
  mode: "closed",
  output: 0,
  message: "闭环模式待命"
};

const defaultIdentification: IdentificationSession = {
  status: "idle",
  message: "等待执行自动辨识"
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });

const AUTO_IDENTIFICATION_ZERO_OUTPUT_SETTLE_MS = 450;
const AUTO_IDENTIFICATION_POLL_MS = 240;
const AUTO_IDENTIFICATION_MAX_WAIT_MS = 10_000;

let subscriptionsRegistered = false;
let renderLoopStarted = false;

const comparePid = (left: PidSessionState["draftPid"], right: PidSessionState["draftPid"]): boolean =>
  left.p === right.p && left.i === right.i && left.d === right.d;

interface SessionStore {
  bootstrapped: boolean;
  bootstrapError?: string;
  ports: SerialPortOption[];
  connectionConfig: PortConfig;
  connection: ConnectionSnapshot;
  control: ControlSnapshot;
  openLoopDraft: number;
  identification: IdentificationSession;
  parserStats: ParserStats;
  latestReportedPid?: PidValues;
  latestSample?: ParsedSample;
  displayedSamples: ParsedSample[];
  pidSession: PidSessionState;
  statusHint: string;
  bootstrap(): Promise<void>;
  refreshPorts(): Promise<void>;
  openTraceWindow(): Promise<void>;
  setOpenLoopDraft(value: number): void;
  enterOpenLoop(): Promise<void>;
  applyOpenLoopOutput(): Promise<void>;
  stopOpenLoopOutput(): Promise<void>;
  restoreClosedLoop(): Promise<void>;
  runAutoIdentification(): Promise<void>;
  setConnectionField<K extends keyof PortConfig>(field: K, value: PortConfig[K]): void;
  openConnection(): Promise<void>;
  closeConnection(): Promise<void>;
  reconnect(): Promise<void>;
  setDraftField(field: "p" | "i" | "d", value: number): void;
  restoreApplied(): void;
  readLatestReportedPid(): void;
  sendDraft(): Promise<void>;
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  bootstrapped: false,
  bootstrapError: undefined,
  ports: [],
  connectionConfig: defaultConnectionConfig,
  connection: defaultConnection,
  control: defaultControl,
  openLoopDraft: 0.15,
  identification: defaultIdentification,
  parserStats: defaultParserStats,
  latestReportedPid: undefined,
  latestSample: undefined,
  displayedSamples: [],
  pidSession: createPidSessionState(),
  statusHint: "请选择串口并开始监听，或先使用内置 Mock Replay 进行联调。",

  async bootstrap() {
    if (subscriptionsRegistered) {
      return;
    }
    try {
      if (!window.pidApi) {
        throw new Error("预加载桥接未注入，无法访问本地串口 API");
      }

      const [settings, ports, connection, control] = await Promise.all([
        window.pidApi.getSettings(),
        window.pidApi.listPorts(),
        window.pidApi.getConnectionSnapshot(),
        window.pidApi.getControlSnapshot()
      ]);

      const nextConnectionConfig = settings.recentConnection ?? defaultConnectionConfig;
      const nextPidSession = createPidSessionState(settings.lastAppliedPid);
      set({
        bootstrapped: true,
        bootstrapError: undefined,
        ports,
        connection,
        control,
        openLoopDraft: control.output || 0.15,
        identification: defaultIdentification,
        connectionConfig: nextConnectionConfig,
        pidSession: nextPidSession
      });

      const unsubscribeConnection = window.pidApi.onConnection((snapshot) => {
        set({
          connection: snapshot,
          statusHint:
            snapshot.state === "connected"
              ? `串口 ${snapshot.config?.path ?? ""} 已连接，图表以 100ms 固定节奏刷新。`
              : snapshot.message
        });
        if (snapshot.state === "disconnected") {
          rollingBuffer.clear();
          set({
            latestReportedPid: undefined,
            displayedSamples: [],
            latestSample: undefined
          });
        }
      });

      const unsubscribeControl = window.pidApi.onControl((snapshot) => {
        set({
          control: snapshot,
          statusHint: snapshot.message
        });
      });

      const unsubscribeSample = window.pidApi.onSample((sample) => {
        rollingBuffer.append(sample);
        set({
          latestReportedPid: sample.reportedPid
            ? { ...sample.reportedPid }
            : get().latestReportedPid,
          latestSample: sample
        });
      });

      const unsubscribeStats = window.pidApi.onParserStats((stats) => {
        set({
          parserStats: stats
        });
      });

      subscriptionsRegistered = true;

      if (!renderLoopStarted) {
        renderLoopStarted = true;
        window.setInterval(() => {
          set({
            displayedSamples: rollingBuffer.snapshot(),
            latestSample: rollingBuffer.snapshot().at(-1)
          });
        }, 100);
      }

      window.addEventListener("beforeunload", () => {
        unsubscribeConnection();
        unsubscribeControl();
        unsubscribeSample();
        unsubscribeStats();
        subscriptionsRegistered = false;
      });
    } catch (error) {
      set({
        bootstrapped: true,
        bootstrapError: error instanceof Error ? error.message : "初始化失败",
        statusHint: error instanceof Error ? error.message : "初始化失败"
      });
    }
  },

  async refreshPorts() {
    const ports = await window.pidApi.listPorts();
    set({ ports });
  },

  async openTraceWindow() {
    await window.pidApi.openTraceWindow();
  },

  setOpenLoopDraft(value) {
    set({
      openLoopDraft: Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
    });
  },

  async enterOpenLoop() {
    try {
      const result = await window.pidApi.setControlMode("open");
      set({
        statusHint: result.message
      });
    } catch (error) {
      set({
        statusHint: error instanceof Error ? error.message : "进入开环模式失败"
      });
    }
  },

  async applyOpenLoopOutput() {
    try {
      const result = await window.pidApi.setOpenLoopOutput(get().openLoopDraft);
      set({
        statusHint: result.message
      });
    } catch (error) {
      set({
        statusHint: error instanceof Error ? error.message : "固定输出设置失败"
      });
    }
  },

  async stopOpenLoopOutput() {
    try {
      const result = await window.pidApi.setOpenLoopOutput(0);
      set({
        statusHint: result.message
      });
    } catch (error) {
      set({
        statusHint: error instanceof Error ? error.message : "停止固定输出失败"
      });
    }
  },

  async restoreClosedLoop() {
    try {
      const result = await window.pidApi.setControlMode("closed");
      set({
        statusHint: result.message
      });
    } catch (error) {
      set({
        statusHint: error instanceof Error ? error.message : "恢复闭环模式失败"
      });
    }
  },

  async runAutoIdentification() {
    const state = get();
    if (!state.connection.writable) {
      set({
        identification: {
          status: "failed",
          message: "串口未连接，无法执行自动辨识",
          updatedAt: Date.now()
        },
        statusHint: "串口未连接，无法执行自动辨识"
      });
      return;
    }

    const targetOutput = Math.min(0.45, Math.max(0.12, state.openLoopDraft || 0.2));
    set({
      identification: {
        status: "preparing",
        message: "正在切换开环模式并准备阶跃测试...",
        updatedAt: Date.now()
      },
      statusHint: "正在切换开环模式并准备阶跃测试..."
    });

    try {
      await window.pidApi.setControlMode("open");
      await window.pidApi.setOpenLoopOutput(0);
      await sleep(AUTO_IDENTIFICATION_ZERO_OUTPUT_SETTLE_MS);

      set({
        identification: {
          status: "running",
          message: `正在执行阶跃测试，固定输出 ${targetOutput.toFixed(3)}...`,
          updatedAt: Date.now()
        },
        statusHint: `正在执行阶跃测试，固定输出 ${targetOutput.toFixed(3)}...`
      });

      const stepStartedAt = Date.now();
      await window.pidApi.setOpenLoopOutput(targetOutput);
      const captureStartedAt = Date.now();
      let samples = rollingBuffer
        .snapshot()
        .filter(
          (sample) =>
            sample.receivedAt >= stepStartedAt - 500 && sample.receivedAt <= Date.now()
        );

      while (true) {
        await sleep(AUTO_IDENTIFICATION_POLL_MS);
        samples = rollingBuffer
          .snapshot()
          .filter(
            (sample) =>
              sample.receivedAt >= stepStartedAt - 500 && sample.receivedAt <= Date.now()
          );

        const steadyState = detectStepSteadyState({
          samples,
          stepStartedAt
        });

        if (steadyState.steady) {
          break;
        }

        if (Date.now() - captureStartedAt >= AUTO_IDENTIFICATION_MAX_WAIT_MS) {
          throw new Error("阶跃响应在限定时间内未进入基本稳态，请检查输出幅值或反馈周期");
        }

        const waitMessage = `正在等待响应进入基本稳态，已采样 ${(
          steadyState.elapsedMs / 1000
        ).toFixed(1)}s...`;
        set({
          identification: {
            status: "running",
            message: waitMessage,
            updatedAt: Date.now()
          },
          statusHint: waitMessage
        });
      }

      set({
        identification: {
          status: "analyzing",
          message: "正在分析响应曲线并计算 PID 初值...",
          updatedAt: Date.now()
        },
        statusHint: "正在分析响应曲线并计算 PID 初值..."
      });

      const result = estimatePidFromStepResponse({
        samples,
        stepStartedAt,
        stepOutput: targetOutput
      });

      set((current) => ({
        pidSession: replaceDraftPid(
          current.pidSession,
          result.recommendedPid,
          "自动辨识已生成草稿 PID 初值"
        ),
        identification: {
          status: "success",
          message: "自动辨识完成，已将建议值写入草稿区",
          result,
          updatedAt: Date.now()
        },
        statusHint: "自动辨识完成，已将建议值写入草稿区"
      }));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "自动辨识失败，请检查反馈和测试输出";
      set({
        identification: {
          status: "failed",
          message,
          updatedAt: Date.now()
        },
        statusHint: message
      });
    } finally {
      try {
        await window.pidApi.setOpenLoopOutput(0);
      } catch {
        // ignore cleanup failures here; the mode reset below is the main safeguard
      }

      try {
        await window.pidApi.setControlMode("closed");
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "自动辨识结束后恢复闭环失败";
        set({
          statusHint: message,
          identification:
            get().identification.status === "success"
              ? {
                  ...get().identification,
                  message: `${get().identification.message}，但恢复闭环失败`,
                  updatedAt: Date.now()
                }
              : {
                  status: "failed",
                  message,
                  updatedAt: Date.now()
                }
        });
      }
    }
  },

  setConnectionField(field, value) {
    set((state) => ({
      connectionConfig: {
        ...state.connectionConfig,
        [field]: value
      }
    }));
  },

  async openConnection() {
    const { connectionConfig } = get();
    const connection = await window.pidApi.openConnection(connectionConfig);
    set({
      connection
    });
  },

  async closeConnection() {
    const connection = await window.pidApi.closeConnection();
    set({ connection });
  },

  async reconnect() {
    const connection = await window.pidApi.reconnect();
    set({ connection });
  },

  setDraftField(field, value) {
    set((state) => ({
      pidSession: updateDraftPid(state.pidSession, field, value)
    }));
  },

  restoreApplied() {
    set((state) => ({
      pidSession: restoreAppliedPid(state.pidSession)
    }));
  },

  readLatestReportedPid() {
    const latestReportedPid = get().latestReportedPid;
    if (!latestReportedPid) {
      set({
        statusHint: "尚未从串口反馈中读取到 PID 值"
      });
      return;
    }

    set((state) => ({
      pidSession: replaceDraftPid(
        state.pidSession,
        latestReportedPid,
        "已读取最近串口反馈 PID"
      ),
      statusHint: "已将最近串口反馈 PID 写入草稿区"
    }));
  },

  async sendDraft() {
    const state = get();
    const sendingSession = {
      ...state.pidSession,
      sendState: createSendingState()
    };
    set({
      pidSession: sendingSession
    });

    const pidSession = await resolveDraftSend(sendingSession, {
      writable: state.connection.writable,
      write: (pid) => window.pidApi.writePid(pid)
    });

    set({
      pidSession,
      statusHint:
        pidSession.sendState.status === "success"
          ? "PID 参数已完成下发并收到 ACK。"
          : pidSession.sendState.message
    });
  }
}));

export const selectPidDirty = (state: SessionStore): boolean =>
  !comparePid(state.pidSession.draftPid, state.pidSession.appliedPid);
