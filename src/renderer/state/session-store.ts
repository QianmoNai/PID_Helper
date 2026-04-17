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
import {
  buildOptimizationTargets,
  combinePerformanceMetrics,
  evaluateClosedLoopResponse,
  generatePidCandidates,
  inspectClosedLoopSettling,
  isMeaningfulImprovement,
  validateOptimizationTarget
} from "@shared/pid-optimizer";
import type {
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

const defaultOptimizationConfig: OptimizationConfig = {
  targetSetpoint: 24,
  maxStepDelta: 10,
  maxRounds: 6
};

const defaultOptimization = (): OptimizationSession => ({
  status: "idle",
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
const CLOSED_LOOP_BASELINE_SETTLE_MS = 700;

let subscriptionsRegistered = false;
let renderLoopStarted = false;
let optimizationAbortRequested = false;
let rendererErrorHandlersRegistered = false;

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

const sampleWindow = (stepStartedAt: number): ParsedSample[] =>
  rollingBuffer
    .snapshot()
    .filter(
      (sample) => sample.receivedAt >= stepStartedAt - 800 && sample.receivedAt <= Date.now()
    );

const isOptimizationRunning = (status: OptimizationSession["status"]): boolean =>
  status === "preparing" ||
  status === "baseline" ||
  status === "trial" ||
  status === "evaluating" ||
  status === "rolling_back";

interface SessionStore {
  bootstrapped: boolean;
  bootstrapError?: string;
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
  openTraceWindow(): Promise<void>;
  openLogDirectory(): Promise<void>;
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
  runClosedLoopOptimization(): Promise<void>;
  stopClosedLoopOptimization(): void;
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
      set({
        bootstrapped: true,
        bootstrapError: undefined,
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

  async openTraceWindow() {
    await window.pidApi.openTraceWindow();
  },

  async openLogDirectory() {
    try {
      const opened = await window.pidApi.openLogDirectory();
      set({
        statusHint: opened ? "已打开日志目录" : "打开日志目录失败"
      });
    } catch (error) {
      writeLog("error", "renderer.logs", "打开日志目录失败", {
        error: normalizeLogError(error)
      });
      set({
        statusHint: error instanceof Error ? error.message : "打开日志目录失败"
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
      state.latestReportedPid ?? state.pidSession.appliedPid ?? state.pidSession.draftPid
    );
    optimizationAbortRequested = false;
    const optimizationTargets = buildOptimizationTargets(state.optimization.config);
    writeLog("info", "renderer.optimization", "开始闭环自动优化", {
      baselineSetpoint,
      targetSetpoint: state.optimization.config.targetSetpoint,
      optimizationTargets,
      config: state.optimization.config,
      baselinePid
    });

    const waitForClosedLoopResponse = async (
      targetSetpoint: number,
      phase: "baseline" | "trial",
      round: number
    ) => {
      const stepResult = await window.pidApi.setSetpoint(targetSetpoint);
      const stepStartedAt = stepResult.acknowledgedAt ?? Date.now();
      const captureStartedAt = Date.now();
      let samples = sampleWindow(stepStartedAt);

      while (true) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        samples = sampleWindow(stepStartedAt);
        const diagnostics = inspectClosedLoopSettling({
          samples,
          stepStartedAt,
          targetSetpoint
        });
        if (diagnostics.settled) {
          writeLog("info", "renderer.optimization", "闭环响应已进入稳态", {
            phase,
            round,
            targetSetpoint,
            diagnostics
          });
          break;
        }

        if (Date.now() - captureStartedAt >= CLOSED_LOOP_MAX_WAIT_MS) {
          writeLog("warn", "renderer.optimization", "闭环响应在限定时间内未进入稳态", {
            phase,
            round,
            targetSetpoint,
            diagnostics,
            sampleCount: samples.length
          });
          throw new Error("闭环响应在限定时间内未进入稳态，请检查目标值或 PID 参数");
        }

        const phaseLabel = phase === "baseline" ? "基线测试" : `候选测试第 ${round} 轮`;
        const waitMessage = `${phaseLabel}：正在等待闭环响应稳定...`;
        set((current) => ({
          optimization: {
            ...current.optimization,
            status: phase,
            message: waitMessage,
            round,
            baselineSetpoint,
            updatedAt: Date.now()
          },
          statusHint: waitMessage
        }));
      }

      return {
        stepStartedAt,
        samples
      };
    };

    let bestPid = clonePid(baselinePid);
    let bestMetrics: PerformanceMetrics | undefined;
    let baselineMetrics: PerformanceMetrics | undefined;
    let acceptedTrials = 0;
    let completedRounds = 0;

    set((current) => ({
      optimization: {
        ...current.optimization,
        status: "preparing",
        message: "正在准备闭环自动优化...",
        round: 0,
        baselineSetpoint,
        result: undefined,
        latestTrial: undefined,
        updatedAt: Date.now()
      },
      statusHint: "正在准备闭环自动优化..."
    }));

    try {
      await window.pidApi.setControlMode("closed");
      await window.pidApi.setSetpoint(state.optimization.config.targetSetpoint);
      await sleep(CLOSED_LOOP_BASELINE_SETTLE_MS);

      const runThreePointEvaluation = async (
        phase: "baseline" | "trial",
        round: number
      ): Promise<PerformanceMetrics> => {
        const metricsList: PerformanceMetrics[] = [];

        for (const [index, targetSetpoint] of optimizationTargets.entries()) {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          const positionLabel =
            index === 0 ? "负偏位置" : index === 1 ? "目标位置" : "正偏位置";
          const response = await waitForClosedLoopResponse(targetSetpoint, phase, round);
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

        const combinedMetrics = combinePerformanceMetrics(metricsList);
        writeLog("info", "renderer.optimization", "完成三位置综合评分", {
          phase,
          round,
          optimizationTargets,
          metricsList,
          combinedMetrics
        });

        return combinedMetrics;
      };

      set((current) => ({
        optimization: {
          ...current.optimization,
          status: "baseline",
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

      baselineMetrics = await runThreePointEvaluation("baseline", 0);
      bestMetrics = baselineMetrics;
      writeLog("info", "renderer.optimization", "完成基线闭环测试", {
        optimizationTargets,
        baselineMetrics
      });

      let stagnantRounds = 0;
      for (let round = 1; round <= state.optimization.config.maxRounds; round += 1) {
        completedRounds = round;
        const candidates = generatePidCandidates(bestPid, round - 1);
        let roundAccepted = false;

        for (const candidate of candidates) {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          await window.pidApi.setSetpoint(state.optimization.config.targetSetpoint);
          await sleep(CLOSED_LOOP_BASELINE_SETTLE_MS);

          set((current) => ({
            optimization: {
              ...current.optimization,
              status: "trial",
              message: `正在测试候选 PID，第 ${round} 轮（三位置阶跃）：${candidate.p.toFixed(3)} / ${candidate.i.toFixed(3)} / ${candidate.d.toFixed(3)}`,
              baselineSetpoint,
              round,
              updatedAt: Date.now()
            },
            statusHint: `正在测试候选 PID，第 ${round} 轮（三位置阶跃）...`
          }));

          writeLog("info", "renderer.optimization", "开始测试候选 PID", {
            round,
            optimizationTargets,
            candidate
          });
          await window.pidApi.writePid(candidate);
          const trialMetrics = await runThreePointEvaluation("trial", round);

          const accepted = isMeaningfulImprovement(bestMetrics.score, trialMetrics.score);
          const reason = accepted
            ? "候选 PID 改善了闭环评分，已保留"
            : "候选 PID 未带来明显改善，已回退";

          set((current) => ({
            optimization: {
              ...current.optimization,
              status: "evaluating",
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
          writeLog("info", "renderer.optimization", "完成候选 PID 评分", {
            round,
            candidate,
            accepted,
            reason,
            trialMetrics,
            bestMetrics
          });

          if (accepted) {
            bestPid = clonePid(candidate);
            bestMetrics = trialMetrics;
            acceptedTrials += 1;
            roundAccepted = true;
            writeLog("info", "renderer.optimization", "接受新的候选 PID", {
              round,
              bestPid,
              bestMetrics
            });
            break;
          }

          set((current) => ({
            optimization: {
              ...current.optimization,
              status: "rolling_back",
              message: "正在回退到当前最佳 PID...",
              baselineSetpoint,
              round,
              updatedAt: Date.now()
            },
            statusHint: "正在回退到当前最佳 PID..."
          }));
          writeLog("info", "renderer.optimization", "回退到当前最佳 PID", {
            round,
            bestPid
          });
          await window.pidApi.writePid(bestPid);
        }

        stagnantRounds = roundAccepted ? 0 : stagnantRounds + 1;
        if (stagnantRounds >= 3) {
          writeLog("info", "renderer.optimization", "连续多轮无提升，提前结束优化", {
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
          message: "闭环自动优化完成，最佳 PID 已写入草稿区",
          baselineSetpoint,
          round: current.optimization.config.maxRounds,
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
    if (!isOptimizationRunning(get().optimization.status)) {
      return;
    }

    set((state) => ({
      optimization: {
        ...state.optimization,
        status: "stopped",
        message: "正在停止闭环自动优化...",
        updatedAt: Date.now()
      },
      statusHint: "正在停止闭环自动优化..."
    }));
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
