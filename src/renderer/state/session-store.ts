import { create } from "zustand";
import { didSampleWindowChange } from "@shared/chart-series";
import { RollingSampleBuffer } from "@shared/rolling-buffer";
import {
  CHART_REFRESH_INTERVAL_MS,
  MOCK_PORT_PATH,
  SAMPLE_WINDOW_MAX_AGE_MS,
  SAMPLE_WINDOW_MAX_POINTS
} from "@shared/constants";
import {
  createPidSessionState,
  createSendingState,
  replaceDraftPid,
  sendDraftPid as resolveDraftSend,
  updateDraftPid
} from "@shared/pid-session";
import {
  detectStepSteadyState,
  estimatePidFromStepResponse
} from "@shared/pid-identification";
import {
  advancePsoSwarm,
  createDefaultPsoOptions,
  createPsoSwarm,
  recordPsoParticleScore
} from "@shared/pid-pso";
import {
  buildOptimizationTargets,
  combinePerformanceMetrics,
  evaluateClosedLoopResponse,
  evaluateStepResponseMetrics,
  getOptimizationScoreProfileLabel,
  inspectClosedLoopTracking,
  inspectClosedLoopSettling,
  summarizeStepResponseMetrics,
  validateOptimizationTarget
} from "@shared/pid-optimizer";
import type {
  ApplicationMode,
  ConnectionSnapshot,
  ControlSnapshot,
  IdentificationSession,
  LogLevel,
  OptimizationConfig,
  OptimizationSession,
  ParsedSample,
  ParserStats,
  PerformanceMetrics,
  PidValues,
  PidSessionState,
  PortConfig,
  SerialPortOption,
  StepResponseMetrics
} from "@shared/types";

const rollingBuffer = new RollingSampleBuffer({
  maxPoints: SAMPLE_WINDOW_MAX_POINTS,
  maxAgeMs: SAMPLE_WINDOW_MAX_AGE_MS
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

const defaultApplicationMode: ApplicationMode = "speed-loop";

const defaultControl: ControlSnapshot = {
  mode: "closed",
  output: 0,
  message: "闭环模式待命"
};

const defaultIdentification: IdentificationSession = {
  status: "idle",
  message: "等待执行自动辨识"
};

const defaultOptimizationConfig: OptimizationConfig = {
  targetSetpoint: 24,
  maxStepDelta: 6,
  swarmSize: 4,
  maxRounds: 3,
  scoreProfile: "balanced"
};

const defaultOptimization = (): OptimizationSession => ({
  status: "idle",
  activeTask: undefined,
  message: "等待执行闭环自动优化",
  config: { ...defaultOptimizationConfig },
  round: 0
});

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });

const AUTO_IDENTIFICATION_ZERO_OUTPUT_SETTLE_MS = 450;
const AUTO_IDENTIFICATION_POLL_MS = 240;
const AUTO_IDENTIFICATION_MAX_WAIT_MS = 10_000;
const CLOSED_LOOP_POLL_MS = 250;
const CLOSED_LOOP_MAX_WAIT_MS = 10_000;
const MOCK_OPTIMIZATION_MIN_PID: PidValues = {
  p: 0.08,
  i: 0.015,
  d: 0.01
};

let subscriptionsRegistered = false;
let renderLoopStarted = false;
let optimizationAbortRequested = false;
let rendererErrorHandlersRegistered = false;
let latestSampleCache: ParsedSample | undefined;
let latestReportedPidCache: PidValues | undefined;

const normalizeLogError = (error: unknown): Record<string, unknown> =>
  error instanceof Error
    ? {
        name: error.name,
        message: error.message,
        stack: error.stack
      }
    : {
        value: String(error)
      };

const writeLog = (
  level: LogLevel,
  source: string,
  message: string,
  context?: Record<string, unknown>
): void => {
  if (!window.pidApi?.writeLog) {
    return;
  }

  void window.pidApi.writeLog(level, source, message, context).catch(() => undefined);
};

const comparePid = (left: PidSessionState["draftPid"], right: PidSessionState["draftPid"]): boolean =>
  left.p === right.p && left.i === right.i && left.d === right.d;

const clonePid = (pid: PidValues): PidValues => ({
  p: pid.p,
  i: pid.i,
  d: pid.d
});

const applyMinimumPid = (pid: PidValues, minimumPid: PidValues): PidValues => ({
  p: Number(Math.max(pid.p, minimumPid.p).toFixed(3)),
  i: Number(Math.max(pid.i, minimumPid.i).toFixed(3)),
  d: Number(Math.max(pid.d, minimumPid.d).toFixed(3))
});

const buildPenaltyMetrics = (baselineScore = 1_000): PerformanceMetrics => {
  const penaltyScore = Number((Math.max(baselineScore * 8, 1_000)).toFixed(4));

  return {
    itae: penaltyScore,
    overshoot: penaltyScore,
    settlingTimeMs: Number(10_000),
    steadyError: penaltyScore,
    controlRipple: penaltyScore,
    score: penaltyScore
  };
};

const sampleWindow = (stepStartedAt: number): ParsedSample[] =>
  rollingBuffer
    .snapshot()
    .filter(
      (sample) => sample.receivedAt >= stepStartedAt - 800 && sample.receivedAt <= Date.now()
    );

const isOptimizationRunning = (status: OptimizationSession["status"]): boolean =>
  status === "preparing" ||
  status === "step-testing" ||
  status === "baseline" ||
  status === "trial" ||
  status === "evaluating" ||
  status === "rolling_back";

interface SessionStore {
  bootstrapped: boolean;
  bootstrapError?: string;
  applicationMode: ApplicationMode;
  ports: SerialPortOption[];
  connectionConfig: PortConfig;
  connection: ConnectionSnapshot;
  control: ControlSnapshot;
  openLoopDraft: number;
  identification: IdentificationSession;
  optimization: OptimizationSession;
  parserStats: ParserStats;
  latestReportedPid?: PidValues;
  latestSample?: ParsedSample;
  displayedSamples: ParsedSample[];
  pidSession: PidSessionState;
  statusHint: string;
  bootstrap(): Promise<void>;
  refreshPorts(): Promise<void>;
  openChartWindow(): Promise<void>;
  openTraceWindow(): Promise<void>;
  openLogWindow(): Promise<void>;
  setOpenLoopDraft(value: number): void;
  enterOpenLoop(): Promise<void>;
  applyOpenLoopOutput(): Promise<void>;
  stopOpenLoopOutput(): Promise<void>;
  restoreClosedLoop(): Promise<void>;
  runAutoIdentification(): Promise<void>;
  setOptimizationField<K extends keyof OptimizationConfig>(
    field: K,
    value: OptimizationConfig[K]
  ): void;
  runClosedLoopStepTest(): Promise<void>;
  runClosedLoopOptimization(): Promise<void>;
  stopClosedLoopOptimization(): void;
  setApplicationMode(mode: ApplicationMode): Promise<void>;
  setConnectionField<K extends keyof PortConfig>(field: K, value: PortConfig[K]): void;
  openConnection(): Promise<void>;
  closeConnection(): Promise<void>;
  reconnect(): Promise<void>;
  setDraftField(field: "p" | "i" | "d", value: number): void;
  readLatestReportedPid(): void;
  sendSetpoint(value: number): Promise<void>;
  sendDraft(): Promise<void>;
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  bootstrapped: false,
  bootstrapError: undefined,
  applicationMode: defaultApplicationMode,
  ports: [],
  connectionConfig: defaultConnectionConfig,
  connection: defaultConnection,
  control: defaultControl,
  openLoopDraft: 0.15,
  identification: defaultIdentification,
  optimization: defaultOptimization(),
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

      if (!rendererErrorHandlersRegistered) {
        window.addEventListener("error", (event) => {
          writeLog("error", "renderer.window", "捕获到前端未处理异常", {
            message: event.message,
            filename: event.filename,
            lineno: event.lineno,
            colno: event.colno
          });
        });
        window.addEventListener("unhandledrejection", (event) => {
          writeLog("error", "renderer.window", "捕获到前端未处理 Promise 拒绝", {
            reason: normalizeLogError(event.reason)
          });
        });
        rendererErrorHandlersRegistered = true;
      }

      const [settings, ports, connection, control] = await Promise.all([
        window.pidApi.getSettings(),
        window.pidApi.listPorts(),
        window.pidApi.getConnectionSnapshot(),
        window.pidApi.getControlSnapshot()
      ]);

      const nextConnectionConfig = settings.recentConnection ?? defaultConnectionConfig;
      const nextPidSession = createPidSessionState(settings.lastAppliedPid);
      const applicationMode = settings.applicationMode ?? defaultApplicationMode;
      set({
        bootstrapped: true,
        bootstrapError: undefined,
        applicationMode,
        ports,
        connection,
        control,
        openLoopDraft: control.output || 0.15,
        identification: defaultIdentification,
        optimization: defaultOptimization(),
        connectionConfig: nextConnectionConfig,
        pidSession: nextPidSession
      });
      writeLog("info", "renderer.bootstrap", "完成界面初始化", {
        applicationMode,
        connection,
        control,
        connectionConfig: nextConnectionConfig
      });

      const unsubscribeConnection = window.pidApi.onConnection((snapshot) => {
        writeLog("info", "renderer.connection", "收到串口连接状态更新", {
          snapshot
        });
        set({
          connection: snapshot,
          statusHint:
            snapshot.state === "connected"
              ? `串口 ${snapshot.config?.path ?? ""} 已连接，图表以 100ms 固定节奏刷新。`
              : snapshot.message
        });
        if (snapshot.state === "disconnected") {
          optimizationAbortRequested = true;
          rollingBuffer.clear();
          latestSampleCache = undefined;
          latestReportedPidCache = undefined;
          set({
            latestReportedPid: undefined,
            displayedSamples: [],
            latestSample: undefined,
            optimization: defaultOptimization()
          });
        }
      });

      const unsubscribeControl = window.pidApi.onControl((snapshot) => {
        writeLog("info", "renderer.control", "收到控制状态更新", {
          snapshot
        });
        set({
          control: snapshot,
          statusHint: snapshot.message
        });
      });

      const unsubscribeSample = window.pidApi.onSample((sample) => {
        rollingBuffer.append(sample);
        latestSampleCache = sample;
        latestReportedPidCache = sample.reportedPid
          ? { ...sample.reportedPid }
          : latestReportedPidCache;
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
          const snapshot = rollingBuffer.snapshot();
          const current = get();
          const sampleWindowChanged = didSampleWindowChange(current.displayedSamples, snapshot);
          const latestSampleChanged =
            current.latestSample?.receivedAt !== latestSampleCache?.receivedAt;
          const latestReportedPidChanged =
            current.latestReportedPid?.p !== latestReportedPidCache?.p ||
            current.latestReportedPid?.i !== latestReportedPidCache?.i ||
            current.latestReportedPid?.d !== latestReportedPidCache?.d;

          if (!sampleWindowChanged && !latestSampleChanged && !latestReportedPidChanged) {
            return;
          }

          set({
            displayedSamples: sampleWindowChanged ? snapshot : current.displayedSamples,
            latestSample: latestSampleChanged ? latestSampleCache : current.latestSample,
            latestReportedPid: latestReportedPidChanged
              ? latestReportedPidCache
              : current.latestReportedPid
          });
        }, CHART_REFRESH_INTERVAL_MS);
      }

      window.addEventListener("beforeunload", () => {
        unsubscribeConnection();
        unsubscribeControl();
        unsubscribeSample();
        unsubscribeStats();
        subscriptionsRegistered = false;
      });
    } catch (error) {
      writeLog("error", "renderer.bootstrap", "界面初始化失败", {
        error: normalizeLogError(error)
      });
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

  async openChartWindow() {
    try {
      const opened = await window.pidApi.openChartWindow();
      set({
        statusHint: opened ? "已打开窗口显示" : "打开窗口显示失败"
      });
    } catch (error) {
      writeLog("error", "renderer.chart", "打开窗口显示失败", {
        error: normalizeLogError(error)
      });
      set({
        statusHint: error instanceof Error ? error.message : "打开窗口显示失败"
      });
    }
  },

  async openTraceWindow() {
    await window.pidApi.openTraceWindow();
  },

  async openLogWindow() {
    try {
      const opened = await window.pidApi.openLogWindow();
      set({
        statusHint: opened ? "已打开日志详情" : "打开日志详情失败"
      });
    } catch (error) {
      writeLog("error", "renderer.logs", "打开日志详情失败", {
        error: normalizeLogError(error)
      });
      set({
        statusHint: error instanceof Error ? error.message : "打开日志详情失败"
      });
    }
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
      writeLog("warn", "renderer.identification", "串口未连接，无法执行自动辨识");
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
    writeLog("info", "renderer.identification", "开始自动辨识", {
      targetOutput,
      openLoopDraft: state.openLoopDraft,
      connection: state.connection
    });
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
      let samples = sampleWindow(stepStartedAt);

      while (true) {
        await sleep(AUTO_IDENTIFICATION_POLL_MS);
        samples = sampleWindow(stepStartedAt);

        const steadyState = detectStepSteadyState({
          samples,
          stepStartedAt
        });

        if (steadyState.steady) {
          writeLog("info", "renderer.identification", "阶跃响应进入基本稳态", {
            targetOutput,
            steadyState,
            sampleCount: samples.length
          });
          break;
        }

        if (Date.now() - captureStartedAt >= AUTO_IDENTIFICATION_MAX_WAIT_MS) {
          writeLog("warn", "renderer.identification", "阶跃响应在限定时间内未进入基本稳态", {
            targetOutput,
            steadyState,
            sampleCount: samples.length
          });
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
      writeLog("info", "renderer.identification", "自动辨识完成", {
        targetOutput,
        result
      });

      const draftSession = replaceDraftPid(
        get().pidSession,
        result.recommendedPid,
        "自动辨识已生成并准备下发 PID 初值"
      );
      const sendingSession = {
        ...draftSession,
        sendState: createSendingState()
      };

      set({
        pidSession: sendingSession,
        identification: {
          status: "analyzing",
          message: "自动辨识完成，正在自动下发 PID 初值...",
          result,
          updatedAt: Date.now()
        },
        statusHint: "自动辨识完成，正在自动下发 PID 初值..."
      });

      const deliveredSession = await resolveDraftSend(sendingSession, {
        writable: get().connection.writable,
        write: (pid) => window.pidApi.writePid(pid)
      });

      if (deliveredSession.sendState.status === "success") {
        writeLog("info", "renderer.identification", "自动辨识结果已自动下发", {
          targetOutput,
          pid: result.recommendedPid,
          sendState: deliveredSession.sendState
        });
        set({
          pidSession: deliveredSession,
          identification: {
            status: "success",
            message: "自动辨识完成，已自动下发初始 PID",
            result,
            updatedAt: Date.now()
          },
          statusHint: "自动辨识完成，已自动下发初始 PID"
        });
      } else {
        writeLog("warn", "renderer.identification", "自动辨识结果自动下发失败", {
          targetOutput,
          pid: result.recommendedPid,
          sendState: deliveredSession.sendState
        });
        set({
          pidSession: deliveredSession,
          identification: {
            status: "success",
            message: `自动辨识完成，但自动下发失败：${deliveredSession.sendState.message}`,
            result,
            updatedAt: Date.now()
          },
          statusHint: `自动辨识完成，但自动下发失败：${deliveredSession.sendState.message}`
        });
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "自动辨识失败，请检查反馈和测试输出";
      writeLog("error", "renderer.identification", "自动辨识失败", {
        targetOutput,
        error: normalizeLogError(error)
      });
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
        writeLog("error", "renderer.identification", "自动辨识收尾恢复闭环失败", {
          error: normalizeLogError(error)
        });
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

  setOptimizationField(field, value) {
    set((state) => ({
      optimization: {
        ...state.optimization,
        config: {
          ...state.optimization.config,
          [field]: value
        }
      }
    }));
  },

  async runClosedLoopStepTest() {
    const state = get();
    if (!state.connection.writable) {
      writeLog("warn", "renderer.optimization", "串口未连接，无法执行闭环阶跃响应测试");
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          activeTask: "step-test",
          message: "串口未连接，无法执行闭环阶跃响应测试",
          updatedAt: Date.now()
        },
        statusHint: "串口未连接，无法执行闭环阶跃响应测试"
      });
      return;
    }

    if (state.control.mode !== "closed") {
      writeLog("warn", "renderer.optimization", "当前不在闭环模式，拒绝启动阶跃响应测试", {
        mode: state.control.mode
      });
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          activeTask: "step-test",
          message: "阶跃响应测试只能在闭环模式下执行",
          updatedAt: Date.now()
        },
        statusHint: "阶跃响应测试只能在闭环模式下执行"
      });
      return;
    }

    const centerSetpoint = Number(state.optimization.config.targetSetpoint.toFixed(3));
    const stepDelta = Number(state.optimization.config.maxStepDelta.toFixed(3));
    if (!Number.isFinite(centerSetpoint)) {
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          activeTask: "step-test",
          message: "测试目标值必须是有效数字",
          updatedAt: Date.now()
        },
        statusHint: "测试目标值必须是有效数字"
      });
      return;
    }

    if (!Number.isFinite(stepDelta) || stepDelta <= 0) {
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          activeTask: "step-test",
          message: "目标值正负变化范围必须大于 0",
          updatedAt: Date.now()
        },
        statusHint: "目标值正负变化范围必须大于 0"
      });
      return;
    }

    const testTargets = buildOptimizationTargets(state.optimization.config);
    if (Math.abs(testTargets[2] - testTargets[0]) < 0.1) {
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          activeTask: "step-test",
          message: "三位置测试点过近，无法形成有效阶跃响应",
          updatedAt: Date.now()
        },
        statusHint: "三位置测试点过近，无法形成有效阶跃响应"
      });
      return;
    }

    const testPid = clonePid(
      state.connection.config?.path === MOCK_PORT_PATH
        ? applyMinimumPid(
            state.latestReportedPid ?? state.pidSession.appliedPid ?? state.pidSession.draftPid,
            MOCK_OPTIMIZATION_MIN_PID
          )
        : state.latestReportedPid ?? state.pidSession.appliedPid ?? state.pidSession.draftPid
    );

    optimizationAbortRequested = false;
    let completedSuccessfully = false;
    writeLog("info", "renderer.optimization", "开始闭环阶跃响应测试", {
      centerSetpoint,
      stepDelta,
      testTargets,
      pid: testPid
    });

    set((current) => ({
      optimization: {
        ...current.optimization,
        status: "step-testing",
        activeTask: "step-test",
        message: `正在准备阶跃响应测试：${centerSetpoint.toFixed(3)} -> ${testTargets[0].toFixed(3)} -> ${testTargets[1].toFixed(3)} -> ${testTargets[2].toFixed(3)} -> ${centerSetpoint.toFixed(3)}...`,
        baselineSetpoint: centerSetpoint,
        round: 0,
        stepTest: undefined,
        updatedAt: Date.now()
      },
      statusHint: `正在准备阶跃响应测试：${centerSetpoint.toFixed(3)} -> ${testTargets[0].toFixed(3)} -> ${testTargets[1].toFixed(3)} -> ${testTargets[2].toFixed(3)} -> ${centerSetpoint.toFixed(3)}...`
    }));

    try {
      await window.pidApi.setControlMode("closed");
      await window.pidApi.writePid(testPid);

      const settleStartResult = await window.pidApi.setSetpoint(centerSetpoint);
      const settleStartedAt = settleStartResult.acknowledgedAt ?? Date.now();
      let settleSamples = sampleWindow(settleStartedAt);
      const settleCaptureStartedAt = Date.now();
      const settleMessage = `正在稳定中心目标：${centerSetpoint.toFixed(3)}...`;

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: "step-testing",
          activeTask: "step-test",
          message: settleMessage,
          baselineSetpoint: centerSetpoint,
          round: 0,
          updatedAt: Date.now()
        },
        statusHint: settleMessage
      }));

      while (true) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        const diagnostics = inspectClosedLoopTracking({
          samples: settleSamples,
          observationStartedAt: settleStartedAt,
          targetSetpoint: centerSetpoint
        });
        if (diagnostics.settled) {
          writeLog("info", "renderer.optimization", "阶跃响应测试中心目标已稳定", {
            centerSetpoint,
            testTargets,
            pid: testPid,
            diagnostics,
            sampleCount: settleSamples.length
          });
          break;
        }

        if (Date.now() - settleCaptureStartedAt >= CLOSED_LOOP_MAX_WAIT_MS) {
          throw new Error("中心目标在限定时间内未进入稳态，请检查 PID 参数或目标值");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        settleSamples = sampleWindow(settleStartedAt);
      }

      const stepSequence = [
        testTargets[0],
        testTargets[1],
        testTargets[2],
        centerSetpoint
      ] as const;
      const pointLabels = ["负偏位置", "目标位置", "正偏位置", "回到目标位置"] as const;
      const points: Array<{
        label: string;
        targetSetpoint: number;
        metrics: StepResponseMetrics;
      }> = [];

      for (const [index, targetSetpoint] of stepSequence.entries()) {
        const label = pointLabels[index] ?? `位置 ${index + 1}`;
        const stepResult = await window.pidApi.setSetpoint(targetSetpoint);
        const stepStartedAt = stepResult.acknowledgedAt ?? Date.now();
        const captureStartedAt = Date.now();
        let samples = sampleWindow(stepStartedAt);
        const waitMessage = `正在执行阶跃响应测试（${label} ${targetSetpoint.toFixed(3)}）...`;

        set((current) => ({
          optimization: {
            ...current.optimization,
            status: "step-testing",
            activeTask: "step-test",
            message: waitMessage,
            baselineSetpoint: centerSetpoint,
            round: index + 1,
            updatedAt: Date.now()
          },
          statusHint: waitMessage
        }));

        while (true) {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          const diagnostics = inspectClosedLoopSettling({
            samples,
            stepStartedAt,
            targetSetpoint
          });
          if (diagnostics.settled) {
            writeLog("info", "renderer.optimization", "阶跃响应测试单段已进入稳态", {
              centerSetpoint,
              label,
              targetSetpoint,
              pid: testPid,
              diagnostics,
              sampleCount: samples.length
            });
            break;
          }

          if (Date.now() - captureStartedAt >= CLOSED_LOOP_MAX_WAIT_MS) {
            throw new Error(`${label} 在限定时间内未进入稳态，请检查目标值或 PID 参数`);
          }

          await sleep(CLOSED_LOOP_POLL_MS);
          samples = sampleWindow(stepStartedAt);
        }

        const metrics = evaluateStepResponseMetrics({
          samples,
          stepStartedAt,
          targetSetpoint
        });
        points.push({
          label,
          targetSetpoint,
          metrics
        });
      }

      const summaryMetrics = summarizeStepResponseMetrics(
        points.map((point) => point.metrics)
      );

      completedSuccessfully = true;
      set((current) => ({
        optimization: {
          ...current.optimization,
          status: "success",
          activeTask: "step-test",
          message: "阶跃响应测试完成",
          baselineSetpoint: centerSetpoint,
          round: 0,
          stepTest: {
            centerSetpoint,
            targets: testTargets,
            pid: clonePid(testPid),
            points,
            summaryMetrics,
            updatedAt: Date.now()
          },
          updatedAt: Date.now()
        },
        statusHint: "阶跃响应测试完成"
      }));
      writeLog("info", "renderer.optimization", "闭环阶跃响应测试完成", {
        centerSetpoint,
        stepDelta,
        testTargets,
        pid: testPid,
        points,
        summaryMetrics
      });
    } catch (error) {
      const stopped = error instanceof Error && error.message === "__OPTIMIZATION_STOPPED__";
      const message = stopped
        ? "闭环阶跃响应测试已停止"
        : error instanceof Error
          ? error.message
          : "闭环阶跃响应测试失败";

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: stopped ? "stopped" : "failed",
          activeTask: "step-test",
          message,
          baselineSetpoint: centerSetpoint,
          round: 0,
          updatedAt: Date.now()
        },
        statusHint: message
      }));
      writeLog(stopped ? "info" : "error", "renderer.optimization", message, {
        centerSetpoint,
        stepDelta,
        testTargets,
        pid: testPid,
        error: stopped ? undefined : normalizeLogError(error)
      });
    } finally {
      optimizationAbortRequested = false;
      try {
        await window.pidApi.setSetpoint(centerSetpoint);
      } catch (error) {
        writeLog(
          "error",
          "renderer.optimization",
          completedSuccessfully
            ? "阶跃响应测试结束后恢复中心目标失败"
            : "阶跃响应测试结束后恢复中心目标失败",
          {
            centerSetpoint,
            error: normalizeLogError(error)
          }
        );
      }
    }
  },

  async runClosedLoopOptimization() {
    const state = get();
    if (!state.connection.writable) {
      writeLog("warn", "renderer.optimization", "串口未连接，无法执行闭环自动优化");
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          message: "串口未连接，无法执行闭环自动优化",
          updatedAt: Date.now()
        },
        statusHint: "串口未连接，无法执行闭环自动优化"
      });
      return;
    }

    if (state.control.mode !== "closed") {
      writeLog("warn", "renderer.optimization", "当前不在闭环模式，拒绝启动闭环自动优化", {
        mode: state.control.mode
      });
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          message: "闭环自动优化只能在闭环模式下执行",
          updatedAt: Date.now()
        },
        statusHint: "闭环自动优化只能在闭环模式下执行"
      });
      return;
    }

    const latestSample = state.latestSample;
    if (!latestSample) {
      writeLog("warn", "renderer.optimization", "尚未收到实时反馈，无法开始闭环自动优化");
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          message: "尚未收到实时反馈，无法开始闭环自动优化",
          updatedAt: Date.now()
        },
        statusHint: "尚未收到实时反馈，无法开始闭环自动优化"
      });
      return;
    }

    const baselineSetpoint = Number(latestSample.target.toFixed(3));
    const validationError = validateOptimizationTarget(
      baselineSetpoint,
      state.optimization.config
    );
    if (validationError) {
      writeLog("warn", "renderer.optimization", "闭环优化目标值校验失败", {
        baselineSetpoint,
        config: state.optimization.config,
        validationError
      });
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          message: validationError,
          updatedAt: Date.now()
        },
        statusHint: validationError
      });
      return;
    }

    const baselinePid = clonePid(
      state.connection.config?.path === MOCK_PORT_PATH
        ? applyMinimumPid(
            state.latestReportedPid ?? state.pidSession.appliedPid ?? state.pidSession.draftPid,
            MOCK_OPTIMIZATION_MIN_PID
          )
        : state.latestReportedPid ?? state.pidSession.appliedPid ?? state.pidSession.draftPid
    );
    optimizationAbortRequested = false;
    const optimizationTargets = buildOptimizationTargets(state.optimization.config);
    const psoOptions = createDefaultPsoOptions(
      baselinePid,
      state.optimization.config.swarmSize,
      state.connection.config?.path === MOCK_PORT_PATH
        ? MOCK_OPTIMIZATION_MIN_PID
        : undefined
    );
    writeLog("info", "renderer.optimization", "开始闭环自动优化", {
      baselineSetpoint,
      targetSetpoint: state.optimization.config.targetSetpoint,
      optimizationTargets,
      psoOptions,
      config: state.optimization.config,
      scoreProfileLabel: getOptimizationScoreProfileLabel(
        state.optimization.config.scoreProfile
      ),
      baselinePid
    });

    const waitForClosedLoopResponse = async (
      targetSetpoint: number,
      phase: "baseline" | "trial",
      round: number,
      phaseLabel = phase === "baseline" ? "基线测试" : `PSO 第 ${round} 次迭代`
    ) => {
      const stepResult = await window.pidApi.setSetpoint(targetSetpoint);
      const stepStartedAt = stepResult.acknowledgedAt ?? Date.now();
      const captureStartedAt = Date.now();
      let samples = sampleWindow(stepStartedAt);
      const waitMessage = `${phaseLabel}：正在等待闭环响应稳定...`;

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: phase,
          activeTask: "optimization",
          message: waitMessage,
          round,
          baselineSetpoint,
          updatedAt: Date.now()
        },
        statusHint: waitMessage
      }));

      while (true) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        const diagnostics = inspectClosedLoopSettling({
          samples,
          stepStartedAt,
          targetSetpoint
        });
        if (diagnostics.settled) {
          writeLog("info", "renderer.optimization", "闭环响应已进入稳态", {
            phase,
            round,
            phaseLabel,
            targetSetpoint,
            diagnostics
          });
          break;
        }

        if (Date.now() - captureStartedAt >= CLOSED_LOOP_MAX_WAIT_MS) {
          writeLog("warn", "renderer.optimization", "闭环响应在限定时间内未进入稳态", {
            phase,
            round,
            phaseLabel,
            targetSetpoint,
            diagnostics,
            sampleCount: samples.length
          });
          throw new Error("闭环响应在限定时间内未进入稳态，请检查目标值或 PID 参数");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        samples = sampleWindow(stepStartedAt);
      }

      return {
        stepStartedAt,
        samples
      };
    };

    const settleAtCenterTarget = async (
      pid: PidValues,
      phase: "baseline" | "trial",
      round: number,
      phaseLabel: string
    ) => {
      writeLog("info", "renderer.optimization", "开始回到中心目标并等待稳态", {
        phase,
        round,
        phaseLabel,
        centerTarget: state.optimization.config.targetSetpoint,
        pid
      });

      await window.pidApi.writePid(pid);
      const setpointResult = await window.pidApi.setSetpoint(
        state.optimization.config.targetSetpoint
      );
      const observationStartedAt = setpointResult.acknowledgedAt ?? Date.now();
      const captureStartedAt = Date.now();
      let samples = sampleWindow(observationStartedAt);
      const waitMessage = `${phaseLabel}：正在等待中心目标稳定...`;

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: phase,
          activeTask: "optimization",
          message: waitMessage,
          round,
          baselineSetpoint,
          updatedAt: Date.now()
        },
        statusHint: waitMessage
      }));

      while (true) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        const diagnostics = inspectClosedLoopTracking({
          samples,
          observationStartedAt,
          targetSetpoint: state.optimization.config.targetSetpoint
        });
        if (diagnostics.settled) {
          writeLog("info", "renderer.optimization", "中心目标已稳定", {
            phase,
            round,
            phaseLabel,
            centerTarget: state.optimization.config.targetSetpoint,
            pid,
            diagnostics,
            sampleCount: samples.length
          });
          return {
            stepStartedAt: observationStartedAt,
            samples
          };
        }

        if (Date.now() - captureStartedAt >= CLOSED_LOOP_MAX_WAIT_MS) {
          writeLog("warn", "renderer.optimization", "中心目标在限定时间内未进入稳态", {
            phase,
            round,
            phaseLabel,
            centerTarget: state.optimization.config.targetSetpoint,
            pid,
            diagnostics,
            sampleCount: samples.length
          });
          throw new Error("中心目标在限定时间内未进入稳态，请检查 PID 参数或目标值");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        samples = sampleWindow(observationStartedAt);
      }
    };

    let bestPid = clonePid(baselinePid);
    let bestMetrics: PerformanceMetrics | undefined;
    let baselineMetrics: PerformanceMetrics | undefined;
    let swarm = createPsoSwarm(baselinePid, psoOptions);
    let acceptedTrials = 0;
    let completedRounds = 0;

    set((current) => ({
      optimization: {
        ...current.optimization,
        status: "preparing",
        activeTask: "optimization",
        message: "正在准备闭环自动优化...",
        round: 0,
        baselineSetpoint,
        result: undefined,
        latestTrial: undefined,
        stepTest: undefined,
        updatedAt: Date.now()
      },
      statusHint: "正在准备闭环自动优化..."
    }));

    try {
      await window.pidApi.setControlMode("closed");
      await settleAtCenterTarget(baselinePid, "baseline", 0, "基线测试预备");

      const runThreePointEvaluation = async (
        phase: "baseline" | "trial",
        round: number,
        baselineMetricsList?: PerformanceMetrics[]
      ): Promise<{
        combinedMetrics: PerformanceMetrics;
        metricsList: PerformanceMetrics[];
      }> => {
        const metricsList: PerformanceMetrics[] = [];

        for (const [index, targetSetpoint] of optimizationTargets.entries()) {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          const positionLabel =
            index === 0 ? "负偏位置" : index === 1 ? "目标位置" : "正偏位置";
          const response = await waitForClosedLoopResponse(
            targetSetpoint,
            phase,
            round,
            phase === "baseline"
              ? `基线测试（${positionLabel}）`
              : `PSO 第 ${round} 次迭代（${positionLabel}）`
          );
          const metrics = evaluateClosedLoopResponse({
            samples: response.samples,
            stepStartedAt: response.stepStartedAt,
            targetSetpoint
          });
          metricsList.push(metrics);

          writeLog("info", "renderer.optimization", "完成单个测试位置评分", {
            phase,
            round,
            index,
            positionLabel,
            targetSetpoint,
            metrics
          });
        }

        const combinedMetrics = combinePerformanceMetrics(metricsList, {
          baselineMetricsList: baselineMetricsList ?? metricsList,
          scoreProfile: state.optimization.config.scoreProfile
        });
        writeLog("info", "renderer.optimization", "完成三位置综合评分", {
          phase,
          round,
          optimizationTargets,
          scoreProfile: state.optimization.config.scoreProfile,
          scoreProfileLabel: getOptimizationScoreProfileLabel(
            state.optimization.config.scoreProfile
          ),
          metricsList,
          combinedMetrics
        });

        return {
          combinedMetrics,
          metricsList
        };
      };

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: "baseline",
          activeTask: "optimization",
          message: `正在执行三位置基线测试：${optimizationTargets
            .map((value) => value.toFixed(3))
            .join(" / ")}...`,
          baselineSetpoint,
          round: 0,
          updatedAt: Date.now()
        },
        statusHint: `正在执行三位置基线测试：${optimizationTargets
          .map((value) => value.toFixed(3))
          .join(" / ")}...`
      }));

      const baselineEvaluation = await runThreePointEvaluation("baseline", 0);
      const baselineMetricsList = baselineEvaluation.metricsList;
      baselineMetrics = baselineEvaluation.combinedMetrics;
      bestMetrics = baselineMetrics;
      swarm = swarm.map((particle, index) =>
        index === 0 ? recordPsoParticleScore(particle, baselineMetrics!.score) : particle
      );
      writeLog("info", "renderer.optimization", "完成基线闭环测试", {
        optimizationTargets,
        baselineMetrics
      });

      let stagnantRounds = 0;
      for (let round = 1; round <= state.optimization.config.maxRounds; round += 1) {
        completedRounds = round;
        if (round > 1) {
          swarm = advancePsoSwarm(swarm, bestPid, psoOptions);
        }

        let roundAccepted = false;
        const particleStartIndex = round === 1 ? 1 : 0;

        for (let particleIndex = particleStartIndex; particleIndex < swarm.length; particleIndex += 1) {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          const particle = swarm[particleIndex]!;
          const candidate = clonePid(particle.position);
          await settleAtCenterTarget(
            bestPid,
            "trial",
            round,
            `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子预备`
          );

          set((current) => ({
            optimization: {
              ...current.optimization,
              status: "trial",
              activeTask: "optimization",
              message: `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子：${candidate.p.toFixed(3)} / ${candidate.i.toFixed(3)} / ${candidate.d.toFixed(3)}`,
              baselineSetpoint,
              round,
              updatedAt: Date.now()
            },
            statusHint: `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子测试中...`
          }));

          writeLog("info", "renderer.optimization", "开始测试 PSO 粒子", {
            round,
            particleId: particle.id,
            particleIndex: particleIndex + 1,
            swarmSize: swarm.length,
            optimizationTargets,
            candidate
          });

          const currentBestScore = bestMetrics!.score;
          let trialMetrics: PerformanceMetrics;
          let accepted = false;
          let reason = "";
          let failed = false;

          try {
            await settleAtCenterTarget(
              candidate,
              "trial",
              round,
              `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子加载`
            );
            trialMetrics = (
              await runThreePointEvaluation("trial", round, baselineMetricsList)
            ).combinedMetrics;
            accepted = trialMetrics.score < currentBestScore;
            reason = accepted
              ? "该粒子刷新了当前最优评分，已保留"
              : "该粒子未刷新当前最优评分，已回退";
          } catch (error) {
            if (error instanceof Error && error.message === "__OPTIMIZATION_STOPPED__") {
              throw error;
            }

            failed = true;
            trialMetrics = buildPenaltyMetrics(currentBestScore);
            reason = `粒子测试失败：${
              error instanceof Error ? error.message : "未知错误"
            }，已记为罚分并回退`;
            writeLog("warn", "renderer.optimization", "PSO 粒子测试失败", {
              round,
              particleId: particle.id,
              particleIndex: particleIndex + 1,
              candidate,
              error: normalizeLogError(error)
            });
          }

          swarm = swarm.map((entry, index) =>
            index === particleIndex ? recordPsoParticleScore(entry, trialMetrics.score) : entry
          );

          set((current) => ({
            optimization: {
              ...current.optimization,
              status: "evaluating",
              activeTask: "optimization",
              message: reason,
              baselineSetpoint,
              round,
              latestTrial: {
                pid: clonePid(candidate),
                metrics: trialMetrics,
                accepted,
                reason
              },
              updatedAt: Date.now()
            },
            statusHint: reason
          }));
          writeLog("info", "renderer.optimization", "完成 PSO 粒子评分", {
            round,
            particleId: particle.id,
            particleIndex: particleIndex + 1,
            candidate,
            accepted,
            failed,
            reason,
            trialMetrics,
            bestMetrics
          });

          if (accepted) {
            bestPid = clonePid(candidate);
            bestMetrics = trialMetrics;
            acceptedTrials += 1;
            roundAccepted = true;
            writeLog("info", "renderer.optimization", "接受新的 PSO 全局最优 PID", {
              round,
              particleId: particle.id,
              bestPid,
              bestMetrics
            });
          } else {
            set((current) => ({
              optimization: {
                ...current.optimization,
                status: "rolling_back",
                activeTask: "optimization",
                message: "正在回退到当前最佳 PID...",
                baselineSetpoint,
                round,
                updatedAt: Date.now()
              },
              statusHint: "正在回退到当前最佳 PID..."
            }));
            writeLog("info", "renderer.optimization", "回退到当前最佳 PID", {
              round,
              particleId: particle.id,
              bestPid
            });
            await window.pidApi.writePid(bestPid);
          }
        }

        stagnantRounds = roundAccepted ? 0 : stagnantRounds + 1;
        if (stagnantRounds >= 2) {
          writeLog("info", "renderer.optimization", "PSO 连续多次迭代无提升，提前结束优化", {
            stagnantRounds,
            completedRounds
          });
          break;
        }
      }

      set((current) => ({
        pidSession: replaceDraftPid(
          current.pidSession,
          bestPid,
          "闭环自动优化已生成最佳 PID 草稿"
        ),
        optimization: {
          ...current.optimization,
          status: "success",
          activeTask: "optimization",
          message: "闭环自动优化完成，最佳 PID 已写入草稿区",
          baselineSetpoint,
          round: completedRounds,
          result: {
            bestPid: clonePid(bestPid),
            baselinePid: clonePid(baselinePid),
            baselineMetrics,
            bestMetrics,
            roundsCompleted: completedRounds,
            acceptedTrials
          },
          updatedAt: Date.now()
        },
        statusHint: "闭环自动优化完成，最佳 PID 已写入草稿区"
      }));
      writeLog("info", "renderer.optimization", "闭环自动优化完成", {
        bestPid,
        baselinePid,
        baselineMetrics,
        bestMetrics,
        completedRounds,
        acceptedTrials
      });
    } catch (error) {
      const stopped = error instanceof Error && error.message === "__OPTIMIZATION_STOPPED__";
      const message = stopped
        ? "闭环自动优化已停止"
        : error instanceof Error
          ? error.message
          : "闭环自动优化失败";

      if (!stopped) {
        try {
          await window.pidApi.writePid(bestPid);
        } catch {
          // ignore rollback failure here, we still surface the original optimization error
        }
      }

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: stopped ? "stopped" : "failed",
          activeTask: "optimization",
          message,
          baselineSetpoint,
          result: bestMetrics
            ? {
                bestPid: clonePid(bestPid),
                baselinePid: clonePid(baselinePid),
                baselineMetrics: baselineMetrics ?? bestMetrics,
                bestMetrics,
                roundsCompleted: completedRounds,
                acceptedTrials
              }
            : undefined,
          updatedAt: Date.now()
        },
        statusHint: message
      }));
      writeLog(stopped ? "info" : "error", "renderer.optimization", message, {
        baselineSetpoint,
        baselinePid,
        bestPid,
        baselineMetrics,
        bestMetrics,
        completedRounds,
        acceptedTrials,
        error: stopped ? undefined : normalizeLogError(error)
      });
    } finally {
      optimizationAbortRequested = false;
      try {
        await window.pidApi.setSetpoint(baselineSetpoint);
      } catch (error) {
        writeLog("error", "renderer.optimization", "优化结束后恢复目标值失败", {
          baselineSetpoint,
          error: normalizeLogError(error)
        });
      }
    }
  },

  stopClosedLoopOptimization() {
    optimizationAbortRequested = true;
    const { optimization } = get();
    const currentStatus = optimization.status;
    if (!isOptimizationRunning(currentStatus)) {
      return;
    }

    const stopMessage =
      optimization.activeTask === "step-test"
        ? "正在停止闭环阶跃响应测试..."
        : "正在停止闭环自动优化...";
    set((state) => ({
      optimization: {
        ...state.optimization,
        status: "stopped",
        activeTask: optimization.activeTask,
        message: stopMessage,
        updatedAt: Date.now()
      },
      statusHint: stopMessage
    }));
  },

  async setApplicationMode(mode) {
    const previousMode = get().applicationMode;
    const modeLabel = mode === "speed-loop" ? "速度环 PID 调节模式" : "位置环 PID 调节模式";
    set({
      applicationMode: mode,
      statusHint: `已切换到${modeLabel}`
    });

    try {
      await window.pidApi.setApplicationMode(mode);
      writeLog("info", "renderer.applicationMode", "已保存应用背景模式", {
        mode
      });
    } catch (error) {
      writeLog("error", "renderer.applicationMode", "保存应用背景模式失败", {
        mode,
        error: normalizeLogError(error)
      });
      set({
        applicationMode: previousMode,
        statusHint: error instanceof Error ? error.message : "保存应用背景模式失败"
      });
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

  async sendSetpoint(value) {
    const state = get();
    if (!state.connection.writable) {
      writeLog("warn", "renderer.control", "串口未连接，无法下发目标值", {
        value
      });
      set({
        statusHint: "串口未连接，无法下发目标值"
      });
      return;
    }

    if (state.control.mode !== "closed") {
      writeLog("warn", "renderer.control", "当前不在闭环模式，拒绝下发目标值", {
        value,
        mode: state.control.mode
      });
      set({
        statusHint: "当前不在闭环模式，无法下发目标值"
      });
      return;
    }

    if (!Number.isFinite(value)) {
      set({
        statusHint: "目标值必须是有效数字"
      });
      return;
    }

    try {
      const result = await window.pidApi.setSetpoint(value);
      writeLog("info", "renderer.control", "目标值下发完成", {
        value,
        result
      });
      set({
        statusHint: result.message
      });
    } catch (error) {
      writeLog("error", "renderer.control", "目标值下发失败", {
        value,
        error: normalizeLogError(error)
      });
      set({
        statusHint: error instanceof Error ? error.message : "目标值下发失败"
      });
    }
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
