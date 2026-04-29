import { create } from "zustand";
import { didSampleWindowChange } from "@shared/chart-series";
import { RollingSampleBuffer } from "@shared/rolling-buffer";
import {
  CHART_REFRESH_INTERVAL_MS,
  MOCK_PORT_PATH,
  POSITION_ANGLE_MAX,
  POSITION_ANGLE_MIN,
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
  buildPureProportionalSearchCandidates,
  buildSpeedLoopDerivativeSearchCandidates,
  buildSpeedLoopIntegralSearchCandidates,
  detectStepSteadyState,
  evaluatePureProportionalResponse,
  evaluateSpeedLoopStageResponse,
  estimatePidFromStepResponse,
  scoreSpeedLoopDerivativeCandidate,
  scoreSpeedLoopIntegralCandidate,
  type PureProportionalResponseMetrics,
  type SpeedLoopStageResponseMetrics
} from "@shared/pid-identification";
import {
  advancePsoSwarm,
  createDefaultPsoOptions,
  createPsoSwarm,
  recordPsoParticleScore
} from "@shared/pid-pso";
import {
  assessOptimizationCandidate,
  assessOptimizationPrefilter,
  buildStagedTuningRatios,
  buildOptimizationTargets,
  combinePerformanceMetrics,
  DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS,
  DEFAULT_MICRO_ADJUSTMENT_PERCENT,
  DEFAULT_STAGED_TUNING_PERCENTAGES,
  evaluateClosedLoopResponse,
  evaluateStepResponseMetrics,
  generateStagedMicroAdjustmentCandidates,
  generateStagedDerivativeCandidates,
  generateStagedIntegralCandidates,
  generateStagedProportionalCandidates,
  getOptimizationScoreProfileLabel,
  inspectClosedLoopSettling,
  inspectClosedLoopTracking,
  normalizeCustomOptimizationScoreWeights,
  sanitizeMicroAdjustmentPercent,
  sanitizeStagedTuningPercentages,
  summarizeStepResponseMetrics,
  validateOptimizationTarget
} from "@shared/pid-optimizer";
import { clampFloatValue, formatFloatValue, normalizeFloatValue } from "@shared/float-utils";
import type {
  ApplicationMode,
  ConnectionSnapshot,
  ControlSnapshot,
  IdentificationQuality,
  IdentificationSession,
  LogLevel,
  OptimizationConfig,
  OptimizationPreferences,
  OptimizationScoreWeights,
  OptimizationStagedTuningPercentages,
  OptimizationSession,
  ParsedSample,
  ParserStats,
  PerformanceMetrics,
  PidWriteResult,
  PidValues,
  PidSessionState,
  PortConfig,
  SerialPortOption,
  StoredSettings,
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

const cloneScoreWeights = (
  weights: OptimizationScoreWeights
): OptimizationScoreWeights => ({
  itae: weights.itae,
  overshoot: weights.overshoot,
  settlingTime: weights.settlingTime,
  steadyError: weights.steadyError,
  controlRipple: weights.controlRipple
});

const sanitizeCustomScoreWeights = (
  weights?: Partial<OptimizationScoreWeights>
): OptimizationScoreWeights =>
  normalizeCustomOptimizationScoreWeights(
    weights ?? DEFAULT_CUSTOM_OPTIMIZATION_SCORE_WEIGHTS
  );

const cloneStagedTuningPercentages = (
  percentages: OptimizationStagedTuningPercentages
): OptimizationStagedTuningPercentages => ({
  p: [...percentages.p],
  i: [...percentages.i],
  d: [...percentages.d]
});

const createDefaultOptimizationConfig = (): OptimizationConfig => ({
  targetSetpoint: 24,
  maxStepDelta: 6,
  swarmSize: 4,
  maxRounds: 3,
  scoreProfile: "conservative",
  strategy: "staged",
  advancedOptionsVisible: false,
  customScoreWeights: sanitizeCustomScoreWeights(),
  stagedTuningPercentages: sanitizeStagedTuningPercentages(
    DEFAULT_STAGED_TUNING_PERCENTAGES
  ),
  microAdjustmentPercent: DEFAULT_MICRO_ADJUSTMENT_PERCENT
});

const createOptimizationConfig = (
  preferences?: StoredSettings["optimizationPreferences"]
): OptimizationConfig => {
  const advancedOptionsVisible = preferences?.advancedOptionsVisible ?? false;
  const scoreProfile =
    !advancedOptionsVisible && preferences?.scoreProfile === "custom"
      ? "conservative"
      : preferences?.scoreProfile ?? "conservative";

  return {
    ...createDefaultOptimizationConfig(),
    advancedOptionsVisible,
    scoreProfile,
    customScoreWeights: sanitizeCustomScoreWeights(preferences?.customScoreWeights),
    stagedTuningPercentages: sanitizeStagedTuningPercentages(
      preferences?.stagedTuningPercentages
    ),
    microAdjustmentPercent: sanitizeMicroAdjustmentPercent(
      preferences?.microAdjustmentPercent
    )
  };
};

const defaultOptimization = (
  config = createDefaultOptimizationConfig()
): OptimizationSession => ({
  status: "idle",
  activeTask: undefined,
  message: "等待执行闭环自动优化",
  config: {
    ...config,
    customScoreWeights: cloneScoreWeights(config.customScoreWeights),
    stagedTuningPercentages: cloneStagedTuningPercentages(
      config.stagedTuningPercentages
    )
  },
  round: 0
});

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });

const AUTO_IDENTIFICATION_ZERO_OUTPUT_SETTLE_MS = 450;
const AUTO_IDENTIFICATION_POLL_MS = 240;
const AUTO_IDENTIFICATION_MIN_CAPTURE_MS = 1_500;
const AUTO_IDENTIFICATION_MAX_CAPTURE_MS = 30_000;
const AUTO_IDENTIFICATION_CAPTURE_MS_BY_MODE: Record<ApplicationMode, number> = {
  "speed-loop": 3_000,
  "position-loop": 8_000
};
const SPEED_STAGE_TRANSITION_SETTLE_MS = 900;
const SPEED_PURE_P_MIN_CAPTURE_MS = 1_800;
const SPEED_PURE_P_MAX_CAPTURE_MS = 3_200;
const SPEED_PURE_P_TAIL_MS = 900;
const SPEED_PURE_P_MAX_TRIALS = 18;
const SPEED_PURE_P_TARGET_MIN_MAGNITUDE = 0.5;
const SPEED_STAGE_I_MIN_CAPTURE_MS = 2_400;
const SPEED_STAGE_I_MAX_CAPTURE_MS = 4_200;
const SPEED_STAGE_D_MIN_CAPTURE_MS = 2_000;
const SPEED_STAGE_D_MAX_CAPTURE_MS = 3_600;
const SPEED_STAGE_CONSECUTIVE_WORSE_LIMIT = 2;
const CLOSED_LOOP_POLL_MS = 250;
const STEP_TEST_CENTER_CAPTURE_MS = 2_500;
const STEP_TEST_POINT_CAPTURE_MS = 4_000;
const OPTIMIZATION_CENTER_CAPTURE_MS = 2_500;
const OPTIMIZATION_POINT_CAPTURE_MS = 4_000;
const OPTIMIZATION_PREFILTER_CAPTURE_MS = 1_800;
const OPTIMIZATION_EARLY_CHECK_MIN_MS = 1_500;
const OPTIMIZATION_EARLY_TAIL_MS = 600;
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
let latestLocalPidWriteAt = 0;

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

const clampPidValue = (value: number, min = 0, max = 500): number =>
  clampFloatValue(value, min, max);

const applyMinimumPid = (pid: PidValues, minimumPid: PidValues): PidValues => ({
  p: clampFloatValue(Math.max(pid.p, minimumPid.p), minimumPid.p, 500),
  i: clampFloatValue(Math.max(pid.i, minimumPid.i), minimumPid.i, 500),
  d: clampFloatValue(Math.max(pid.d, minimumPid.d), minimumPid.d, 500)
});

const clampPositionAngle = (value: number): number =>
  clampFloatValue(value, POSITION_ANGLE_MIN, POSITION_ANGLE_MAX);

const maxPositionStepDelta = (centerSetpoint: number): number =>
  Math.max(
    0,
    Math.min(centerSetpoint - POSITION_ANGLE_MIN, POSITION_ANGLE_MAX - centerSetpoint)
  );

const normalizePositionOptimizationConfig = (
  config: OptimizationConfig
): OptimizationConfig => {
  const targetSetpoint = clampPositionAngle(config.targetSetpoint);
  const deltaLimit = maxPositionStepDelta(targetSetpoint);
  const maxStepDelta = Math.min(Math.max(config.maxStepDelta, 0), deltaLimit);

  return {
    ...config,
    targetSetpoint,
    maxStepDelta: normalizeFloatValue(maxStepDelta)
  };
};

const validatePositionSetpoint = (value: number): string | null => {
  if (value < POSITION_ANGLE_MIN || value > POSITION_ANGLE_MAX) {
    return `位置环目标角度必须在 ${POSITION_ANGLE_MIN}° ~ ${POSITION_ANGLE_MAX}° 范围内`;
  }
  return null;
};

const validatePositionOptimizationConfig = (
  config: OptimizationConfig
): string | null => {
  const targetError = validatePositionSetpoint(config.targetSetpoint);
  if (targetError) {
    return targetError;
  }

  const lowTarget = config.targetSetpoint - config.maxStepDelta;
  const highTarget = config.targetSetpoint + config.maxStepDelta;
  if (lowTarget < POSITION_ANGLE_MIN || highTarget > POSITION_ANGLE_MAX) {
    return `位置环三位置测试点必须全部落在 ${POSITION_ANGLE_MIN}° ~ ${POSITION_ANGLE_MAX}° 范围内，请减小目标值正负变化范围`;
  }
  return null;
};

const clampPidForOptimization = (
  pid: PidValues,
  minimumPid: PidValues = { p: 0, i: 0, d: 0 }
): PidValues => ({
  p: clampPidValue(pid.p, minimumPid.p),
  i: clampPidValue(pid.i, minimumPid.i),
  d: clampPidValue(pid.d, minimumPid.d)
});

const pidKey = (pid: PidValues): string =>
  `${formatFloatValue(pid.p)}:${formatFloatValue(pid.i)}:${formatFloatValue(pid.d)}`;

const uniquePidCandidates = (candidates: PidValues[]): PidValues[] => {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = pidKey(candidate);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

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

const resolveAutoIdentificationCaptureMs = (mode: ApplicationMode): number =>
  AUTO_IDENTIFICATION_CAPTURE_MS_BY_MODE[mode];

const applicationModeLabel = (mode: ApplicationMode): string =>
  mode === "speed-loop" ? "速度环 PID 调节模式" : "位置环 PID 调节模式";

const clampAutoIdentificationCaptureMs = (value: number): number =>
  Math.round(
    Math.min(
      AUTO_IDENTIFICATION_MAX_CAPTURE_MS,
      Math.max(AUTO_IDENTIFICATION_MIN_CAPTURE_MS, Number.isFinite(value) ? value : 0)
    )
  );

const formatSeconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

const identificationQualityReasonLabel = (reason: string): string => {
  switch (reason) {
    case "not-enough-baseline":
      return "基线采样不足";
    case "not-enough-post-step":
      return "阶跃后采样不足";
    case "warming-up":
      return "响应时间偏短";
    case "too-little-motion":
      return "反馈变化过小";
    case "not-enough-recent-samples":
      return "末段样本不足";
    case "still-drifting":
      return "响应仍在漂移";
    case "steady":
      return "响应已基本稳定";
    default:
      return reason;
  }
};

const identificationQualityMessage = (quality: IdentificationQuality): string =>
  quality.steady
    ? `采样质量：响应已基本稳定（采样 ${formatSeconds(quality.captureDurationMs)}）`
    : `采样质量提示：固定采样 ${formatSeconds(
        quality.captureDurationMs
      )} 内未完全稳定（${identificationQualityReasonLabel(
        quality.reason
      )}），结果可用但建议必要时延长采样时长`;

const isOptimizationRunning = (status: OptimizationSession["status"]): boolean =>
  status === "preparing" ||
  status === "step-testing" ||
  status === "baseline" ||
  status === "trial" ||
  status === "evaluating" ||
  status === "rolling_back";

interface ClosedLoopCaptureOptions {
  captureMs?: number;
  minCaptureMs?: number;
  tailDurationMs?: number;
  earlyCompletion?: boolean;
  rejectionReference?: PerformanceMetrics;
}

const optimizationPositionLabel = (index: number): string =>
  index === 0 ? "负偏位置" : index === 1 ? "目标位置" : "正偏位置";

const optimizationPrefilterRisk = (metrics: PerformanceMetrics): number =>
  metrics.overshoot * 3 +
  metrics.controlRipple * 0.5 +
  metrics.steadyError * 0.3 +
  metrics.itae * 0.05;

const resolveOptimizationPrefilterTargetIndex = (
  metricsList: PerformanceMetrics[]
): number => {
  const edgeIndexes = [0, 2].filter((index) => metricsList[index]);
  if (edgeIndexes.length === 0) {
    return 0;
  }

  return edgeIndexes.reduce((bestIndex, index) =>
    optimizationPrefilterRisk(metricsList[index]!) >
    optimizationPrefilterRisk(metricsList[bestIndex]!)
      ? index
      : bestIndex
  );
};

interface SessionStore {
  bootstrapped: boolean;
  bootstrapError?: string;
  applicationMode: ApplicationMode;
  ports: SerialPortOption[];
  connectionConfig: PortConfig;
  connection: ConnectionSnapshot;
  control: ControlSnapshot;
  openLoopDraft: number;
  autoIdentificationCaptureMs: number;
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
  setAutoIdentificationCaptureMs(value: number): void;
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
  writePidAndRemember(pid: PidValues): Promise<PidWriteResult>;
  setDraftField(field: "p" | "i" | "d", value: number): void;
  readLatestReportedPid(): void;
  sendSetpoint(value: number): Promise<void>;
  sendDraft(): Promise<void>;
}

const resolveEffectivePid = (
  state: Pick<SessionStore, "latestReportedPid" | "latestSample" | "pidSession">
): PidValues => {
  const latestSampleAt = state.latestSample?.receivedAt ?? 0;
  if (latestLocalPidWriteAt > latestSampleAt) {
    return state.pidSession.appliedPid;
  }
  return state.latestReportedPid ?? state.pidSession.appliedPid ?? state.pidSession.draftPid;
};

const buildOptimizationPreferences = (
  config: OptimizationConfig
): OptimizationPreferences => ({
  advancedOptionsVisible: config.advancedOptionsVisible,
  scoreProfile: config.scoreProfile,
  customScoreWeights: sanitizeCustomScoreWeights(config.customScoreWeights),
  stagedTuningPercentages: sanitizeStagedTuningPercentages(
    config.stagedTuningPercentages
  ),
  microAdjustmentPercent: sanitizeMicroAdjustmentPercent(config.microAdjustmentPercent)
});

const resolveEffectiveStagedTuningSettings = (
  config: OptimizationConfig
): {
  stagedTuningPercentages: OptimizationStagedTuningPercentages;
  microAdjustmentPercent: number;
} => {
  if (!config.advancedOptionsVisible) {
    return {
      stagedTuningPercentages: sanitizeStagedTuningPercentages(
        DEFAULT_STAGED_TUNING_PERCENTAGES
      ),
      microAdjustmentPercent: DEFAULT_MICRO_ADJUSTMENT_PERCENT
    };
  }

  return {
    stagedTuningPercentages: sanitizeStagedTuningPercentages(
      config.stagedTuningPercentages
    ),
    microAdjustmentPercent: sanitizeMicroAdjustmentPercent(
      config.microAdjustmentPercent
    )
  };
};

const persistOptimizationPreferences = (config: OptimizationConfig): void => {
  if (!window.pidApi?.saveOptimizationPreferences) {
    return;
  }

  void window.pidApi
    .saveOptimizationPreferences(buildOptimizationPreferences(config))
    .catch((error) => {
      writeLog("error", "renderer.optimization", "保存闭环优化高级设置失败", {
        config,
        error: normalizeLogError(error)
      });
    });
};

export const useSessionStore = create<SessionStore>((set, get) => ({
  bootstrapped: false,
  bootstrapError: undefined,
  applicationMode: defaultApplicationMode,
  ports: [],
  connectionConfig: defaultConnectionConfig,
  connection: defaultConnection,
  control: defaultControl,
  openLoopDraft: 0.15,
  autoIdentificationCaptureMs: resolveAutoIdentificationCaptureMs(defaultApplicationMode),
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
      const optimizationConfig = createOptimizationConfig(settings.optimizationPreferences);
      set({
        bootstrapped: true,
        bootstrapError: undefined,
        applicationMode,
        ports,
        connection,
        control,
        openLoopDraft: control.output || 0.15,
        autoIdentificationCaptureMs: resolveAutoIdentificationCaptureMs(applicationMode),
        identification: defaultIdentification,
        optimization: defaultOptimization(optimizationConfig),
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
            optimization: defaultOptimization(get().optimization.config)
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

  setAutoIdentificationCaptureMs(value) {
    set({
      autoIdentificationCaptureMs: clampAutoIdentificationCaptureMs(value)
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
    if (state.applicationMode === "position-loop") {
      const message =
        "位置环背景下不启用自动辨识，请使用阶跃响应测试或闭环自动优化";
      writeLog("warn", "renderer.identification", message);
      set({
        identification: {
          status: "failed",
          message,
          updatedAt: Date.now()
        },
        statusHint: message
      });
      return;
    }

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

    if (state.applicationMode === "speed-loop") {
      const configuredSetpoint = state.optimization.config.targetSetpoint;
      const targetSetpoint = normalizeFloatValue(configuredSetpoint);
      const baselineSetpoint = targetSetpoint;

      if (
        !Number.isFinite(targetSetpoint) ||
        Math.abs(targetSetpoint) < SPEED_PURE_P_TARGET_MIN_MAGNITUDE
      ) {
        const message = "速度环纯 P 辨识需要非零速度目标 SP";
        set({
          identification: {
            status: "failed",
            message,
            updatedAt: Date.now()
          },
          statusHint: message
        });
        return;
      }

      const captureDurationMs = clampAutoIdentificationCaptureMs(
        state.autoIdentificationCaptureMs
      );
      const pTrialCaptureMs = Math.min(
        SPEED_PURE_P_MAX_CAPTURE_MS,
        Math.max(SPEED_PURE_P_MIN_CAPTURE_MS, Math.round(captureDurationMs * 0.55))
      );
      const iTrialCaptureMs = Math.min(
        SPEED_STAGE_I_MAX_CAPTURE_MS,
        Math.max(SPEED_STAGE_I_MIN_CAPTURE_MS, Math.round(captureDurationMs * 0.75))
      );
      const dTrialCaptureMs = Math.min(
        SPEED_STAGE_D_MAX_CAPTURE_MS,
        Math.max(SPEED_STAGE_D_MIN_CAPTURE_MS, Math.round(captureDurationMs * 0.65))
      );
      const baselinePid = clonePid(resolveEffectivePid(state));
      const minimumP =
        state.connection.config?.path === MOCK_PORT_PATH
          ? MOCK_OPTIMIZATION_MIN_PID.p
          : 0.02;
      const seedP = baselinePid.p > 0 ? baselinePid.p : minimumP;
      const pCandidates = buildPureProportionalSearchCandidates(
        seedP,
        minimumP
      ).slice(0, SPEED_PURE_P_MAX_TRIALS);
      let bestPTrial:
        | {
            p: number;
            metrics: PureProportionalResponseMetrics;
            sampleCount: number;
          }
        | undefined;
      let bestITrial:
        | {
            i: number;
            metrics: SpeedLoopStageResponseMetrics;
            sampleCount: number;
          }
        | undefined;
      let bestDTrial:
        | {
            d: number;
            metrics: SpeedLoopStageResponseMetrics;
            sampleCount: number;
          }
        | undefined;
      let completedTrials = 0;
      let totalObservedCaptureMs = 0;
      let completedSuccessfully = false;
      let pTrialCount = 0;
      let iTrialCount = 0;
      let dTrialCount = 0;

      writeLog("info", "renderer.identification", "开始速度环分阶段自动辨识", {
        targetSetpoint,
        baselineSetpoint,
        baselinePid,
        captureDurationMs,
        pTrialCaptureMs,
        iTrialCaptureMs,
        dTrialCaptureMs,
        pCandidates
      });
      set({
        identification: {
          status: "preparing",
          message: `正在准备速度环分阶段辨识：目标 SP ${targetSetpoint.toFixed(
            3
          )}，将按 P -> I -> D 执行...`,
          quality: undefined,
          updatedAt: Date.now()
        },
        statusHint: `正在准备速度环分阶段辨识：目标 SP ${targetSetpoint.toFixed(
          3
        )}，将按 P -> I -> D 执行...`
      });

      const setIdentificationStatus = (
        message: string,
        status: IdentificationSession["status"] = "running"
      ): void => {
        set({
          identification: {
            ...get().identification,
            status,
            message,
            updatedAt: Date.now()
          },
          statusHint: message
        });
      };

      const runSpeedLoopFixedCapture = async (
        pid: PidValues,
        label: string,
        captureMs: number
      ): Promise<{
        samples: ParsedSample[];
        observationStartedAt: number;
      }> => {
        setIdentificationStatus(`${label}：正在保持目标 SP 并准备单点观测...`);
        await window.pidApi.setControlMode("closed");
        const stepResult = await window.pidApi.setSetpoint(targetSetpoint);
        await sleep(SPEED_STAGE_TRANSITION_SETTLE_MS);
        const writeResult = await get().writePidAndRemember(pid);
        const observationStartedAt = Math.max(
          writeResult.acknowledgedAt ?? Date.now(),
          stepResult.acknowledgedAt ?? Date.now()
        );
        const captureStartedAt = Date.now();
        let samples = sampleWindow(observationStartedAt);

        while (Date.now() - captureStartedAt < captureMs) {
          await sleep(AUTO_IDENTIFICATION_POLL_MS);
          samples = sampleWindow(observationStartedAt);
          const elapsedMs = Math.min(Date.now() - captureStartedAt, captureMs);
          setIdentificationStatus(
            `${label}：采样 ${formatSeconds(elapsedMs)} / ${formatSeconds(captureMs)}...`
          );
        }

        totalObservedCaptureMs += captureMs;
        return {
          samples,
          observationStartedAt
        };
      };

      try {
        await window.pidApi.setControlMode("closed");
        await window.pidApi.setSetpoint(targetSetpoint);
        await sleep(SPEED_STAGE_TRANSITION_SETTLE_MS);

        let foundTargetBand = false;
        let crossedBelowTargetBand = false;
        for (const [index, candidateP] of pCandidates.entries()) {
          const trialPid = {
            p: candidateP,
            i: 0,
            d: 0
          };
          const response = await runSpeedLoopFixedCapture(
            trialPid,
            `P 阶段 ${index + 1}/${pCandidates.length} · P=${formatFloatValue(candidateP)}`,
            pTrialCaptureMs
          );

          const metrics = evaluatePureProportionalResponse({
            samples: response.samples,
            targetSetpoint,
            observationStartedAt: response.observationStartedAt,
            tailDurationMs: SPEED_PURE_P_TAIL_MS
          });
          completedTrials += 1;
          pTrialCount += 1;

          const trial = {
            p: candidateP,
            metrics,
            sampleCount: response.samples.length
          };
          if (!bestPTrial || metrics.score < bestPTrial.metrics.score) {
            bestPTrial = trial;
          }

          foundTargetBand =
            foundTargetBand ||
            (metrics.steadyErrorPercent >= 15 && metrics.steadyErrorPercent <= 20);

          writeLog("info", "renderer.identification", "完成 P 阶段候选测试", {
            candidateP,
            metrics,
            sampleCount: response.samples.length,
            bestP: bestPTrial.p
          });

          const candidateMessage = `P 阶段：P=${formatFloatValue(
            candidateP
          )}：稳态误差 ${metrics.steadyErrorPercent.toFixed(
            1
          )}%，当前最佳 P=${formatFloatValue(bestPTrial.p)}`;
          setIdentificationStatus(candidateMessage);

          if (metrics.steadyErrorPercent < 15) {
            if (foundTargetBand || crossedBelowTargetBand || completedTrials >= 3) {
              break;
            }
            crossedBelowTargetBand = true;
          }
          if (metrics.steadyErrorPercent < 10 && bestPTrial) {
            break;
          }
        }

        if (!bestPTrial) {
          throw new Error("P 阶段未获得有效候选，请检查速度目标 SP 和反馈数据");
        }

        const iReferenceResponse = await runSpeedLoopFixedCapture(
          {
            p: bestPTrial.p,
            i: 0,
            d: 0
          },
          "I 阶段基线确认 · I=0.000",
          iTrialCaptureMs
        );
        const iReferenceMetrics = evaluateSpeedLoopStageResponse({
          samples: iReferenceResponse.samples,
          targetSetpoint,
          observationStartedAt: iReferenceResponse.observationStartedAt
        });
        completedTrials += 1;
        iTrialCount += 1;
        bestITrial = {
          i: 0,
          metrics: iReferenceMetrics,
          sampleCount: iReferenceResponse.samples.length
        };
        const iCandidates = buildSpeedLoopIntegralSearchCandidates(bestPTrial.p)
          .filter((candidate) => candidate > 0)
          .slice(0, 8);
        let iBestScore = scoreSpeedLoopIntegralCandidate(iReferenceMetrics, iReferenceMetrics);
        let consecutiveIWorse = 0;

        for (const [index, candidateI] of iCandidates.entries()) {
          const response = await runSpeedLoopFixedCapture(
            {
              p: bestPTrial.p,
              i: candidateI,
              d: 0
            },
            `I 阶段 ${index + 1}/${iCandidates.length} · I=${formatFloatValue(candidateI)}`,
            iTrialCaptureMs
          );
          const metrics = evaluateSpeedLoopStageResponse({
            samples: response.samples,
            targetSetpoint,
            observationStartedAt: response.observationStartedAt
          });
          const score = scoreSpeedLoopIntegralCandidate(metrics, iReferenceMetrics);
          completedTrials += 1;
          iTrialCount += 1;

          writeLog("info", "renderer.identification", "完成 I 阶段候选测试", {
            candidateI,
            metrics,
            score,
            referenceMetrics: iReferenceMetrics
          });

          if (score < iBestScore) {
            iBestScore = score;
            bestITrial = {
              i: candidateI,
              metrics,
              sampleCount: response.samples.length
            };
            consecutiveIWorse = 0;
          } else {
            consecutiveIWorse += 1;
          }

          setIdentificationStatus(
            `I 阶段：I=${formatFloatValue(candidateI)}，稳态误差 ${metrics.steadyErrorPercent.toFixed(
              1
            )}%，当前最佳 I=${formatFloatValue(bestITrial.i)}`
          );

          if (
            metrics.overshootPercent > Math.max(iReferenceMetrics.overshootPercent + 8, 12) ||
            metrics.inputRipple > iReferenceMetrics.inputRipple * 1.8 + 0.05 ||
            consecutiveIWorse >= SPEED_STAGE_CONSECUTIVE_WORSE_LIMIT
          ) {
            break;
          }
        }

        if (!bestITrial) {
          throw new Error("I 阶段未获得有效候选");
        }

        bestDTrial = {
          d: 0,
          metrics: bestITrial.metrics,
          sampleCount: bestITrial.sampleCount
        };
        dTrialCount += 1;
        const dCandidates = buildSpeedLoopDerivativeSearchCandidates(bestPTrial.p)
          .filter((candidate) => candidate > 0)
          .slice(0, 8);
        let dBestScore = scoreSpeedLoopDerivativeCandidate(
          bestITrial.metrics,
          bestITrial.metrics
        );
        let consecutiveDWorse = 0;

        for (const [index, candidateD] of dCandidates.entries()) {
          const response = await runSpeedLoopFixedCapture(
            {
              p: bestPTrial.p,
              i: bestITrial.i,
              d: candidateD
            },
            `D 阶段 ${index + 1}/${dCandidates.length} · D=${formatFloatValue(candidateD)}`,
            dTrialCaptureMs
          );
          const metrics = evaluateSpeedLoopStageResponse({
            samples: response.samples,
            targetSetpoint,
            observationStartedAt: response.observationStartedAt
          });
          const score = scoreSpeedLoopDerivativeCandidate(metrics, bestITrial.metrics);
          completedTrials += 1;
          dTrialCount += 1;

          writeLog("info", "renderer.identification", "完成 D 阶段候选测试", {
            candidateD,
            metrics,
            score,
            referenceMetrics: bestITrial.metrics
          });

          if (score < dBestScore) {
            dBestScore = score;
            bestDTrial = {
              d: candidateD,
              metrics,
              sampleCount: response.samples.length
            };
            consecutiveDWorse = 0;
          } else {
            consecutiveDWorse += 1;
          }

          setIdentificationStatus(
            `D 阶段：D=${formatFloatValue(candidateD)}，超调 ${metrics.overshootPercent.toFixed(
              1
            )}%，当前最佳 D=${formatFloatValue(bestDTrial.d)}`
          );

          if (
            metrics.steadyErrorPercent > bestITrial.metrics.steadyErrorPercent + 6 ||
            metrics.inputRipple > bestITrial.metrics.inputRipple * 1.5 + 0.04 ||
            consecutiveDWorse >= SPEED_STAGE_CONSECUTIVE_WORSE_LIMIT
          ) {
            break;
          }
        }

        if (!bestDTrial) {
          throw new Error("D 阶段未获得有效候选");
        }

        const recommendedPid = {
          p: normalizeFloatValue(bestPTrial.p),
          i: normalizeFloatValue(bestITrial.i),
          d: normalizeFloatValue(bestDTrial.d)
        };
        const finalMetrics = bestDTrial.metrics;
        const quality: IdentificationQuality = {
          steady: finalMetrics.overshootPercent <= 12 && finalMetrics.actualRipplePercent <= 8,
          reason:
            finalMetrics.overshootPercent <= 12 && finalMetrics.actualRipplePercent <= 8
              ? "steady"
              : "still-drifting",
          elapsedMs: dTrialCaptureMs,
          observedAmplitude: normalizeFloatValue(
            Math.abs(targetSetpoint - finalMetrics.steadyActual)
          ),
          captureDurationMs: totalObservedCaptureMs,
          message: `分阶段辨识完成：P=${formatFloatValue(bestPTrial.p)}，I=${formatFloatValue(
            bestITrial.i
          )}，D=${formatFloatValue(bestDTrial.d)}；P 阶段静差 ${bestPTrial.metrics.steadyErrorPercent.toFixed(
            1
          )}%，D 阶段超调 ${bestDTrial.metrics.overshootPercent.toFixed(1)}%`
        };
        const result = {
          recommendedPid,
          method: "speed-loop-staged" as const,
          stepOutput: targetSetpoint,
          initialValue: normalizeFloatValue(state.latestSample?.actual ?? 0),
          finalValue: finalMetrics.steadyActual,
          processGain: bestPTrial.p,
          deadTimeMs: 0,
          timeConstantMs: finalMetrics.settlingTimeMs,
          pureP: {
            targetSetpoint,
            selectedP: bestPTrial.p,
            steadyActual: bestPTrial.metrics.steadyActual,
            steadyError: bestPTrial.metrics.steadyError,
            steadyErrorPercent: bestPTrial.metrics.steadyErrorPercent,
            actualRipple: bestPTrial.metrics.actualRipple,
            inputRipple: bestPTrial.metrics.inputRipple,
            trialCount: pTrialCount
          },
          stagedSpeedLoop: {
            targetSetpoint,
            iStage: {
              selectedI: bestITrial.i,
              steadyError: bestITrial.metrics.steadyError,
              steadyErrorPercent: bestITrial.metrics.steadyErrorPercent,
              overshootPercent: bestITrial.metrics.overshootPercent,
              settlingTimeMs: bestITrial.metrics.settlingTimeMs,
              actualRipple: bestITrial.metrics.actualRipple,
              inputRipple: bestITrial.metrics.inputRipple,
              trialCount: iTrialCount
            },
            dStage: {
              selectedD: bestDTrial.d,
              steadyError: bestDTrial.metrics.steadyError,
              steadyErrorPercent: bestDTrial.metrics.steadyErrorPercent,
              overshootPercent: bestDTrial.metrics.overshootPercent,
              settlingTimeMs: bestDTrial.metrics.settlingTimeMs,
              actualRipple: bestDTrial.metrics.actualRipple,
              inputRipple: bestDTrial.metrics.inputRipple,
              trialCount: dTrialCount
            },
            totalTrialCount: completedTrials
          }
        };

        writeLog("info", "renderer.identification", "速度环分阶段自动辨识完成", {
          targetSetpoint,
          result,
          quality,
          completedTrials,
          totalObservedCaptureMs
        });

        const draftSession = replaceDraftPid(
          get().pidSession,
          result.recommendedPid,
          "速度环分阶段辨识已生成并准备下发 PID 初值"
        );
        const sendingSession = {
          ...draftSession,
          sendState: createSendingState()
        };

        set({
          pidSession: sendingSession,
          identification: {
            status: "analyzing",
            message: "速度环分阶段辨识完成，正在自动下发 PID 初值...",
            result,
            quality,
            updatedAt: Date.now()
          },
          statusHint: "速度环分阶段辨识完成，正在自动下发 PID 初值..."
        });

        const deliveredSession = await resolveDraftSend(sendingSession, {
          writable: get().connection.writable,
          write: (pid) => get().writePidAndRemember(pid)
        });

        completedSuccessfully = deliveredSession.sendState.status === "success";
        if (!completedSuccessfully) {
          try {
            await get().writePidAndRemember(baselinePid);
          } catch (rollbackError) {
            writeLog("error", "renderer.identification", "分阶段辨识下发失败后回退 PID 失败", {
              baselinePid,
              error: normalizeLogError(rollbackError)
            });
          }
        }
        set({
          pidSession: deliveredSession,
          identification: {
            status: "success",
            message:
              deliveredSession.sendState.status === "success"
                ? `速度环分阶段辨识完成，已自动下发初始 PID。${quality.message}`
                : `速度环分阶段辨识完成，但自动下发失败：${deliveredSession.sendState.message}。${quality.message}`,
            result,
            quality,
            updatedAt: Date.now()
          },
          statusHint:
            deliveredSession.sendState.status === "success"
              ? `速度环分阶段辨识完成，已自动下发初始 PID。${quality.message}`
              : `速度环分阶段辨识完成，但自动下发失败：${deliveredSession.sendState.message}。${quality.message}`
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "速度环分阶段自动辨识失败";
        writeLog("error", "renderer.identification", "速度环分阶段自动辨识失败", {
          targetSetpoint,
          baselinePid,
          completedTrials,
          bestPTrial,
          bestITrial,
          bestDTrial,
          error: normalizeLogError(error)
        });
        try {
          await get().writePidAndRemember(baselinePid);
        } catch (rollbackError) {
          writeLog("error", "renderer.identification", "分阶段辨识失败后回退 PID 失败", {
            baselinePid,
            error: normalizeLogError(rollbackError)
          });
        }
        set({
          identification: {
            status: "failed",
            message,
            quality: undefined,
            updatedAt: Date.now()
          },
          statusHint: message
        });
      } finally {
        try {
          await window.pidApi.setControlMode("closed");
        } catch (error) {
          writeLog("error", "renderer.identification", "分阶段辨识结束后恢复闭环失败", {
            error: normalizeLogError(error)
          });
        }
        try {
          await window.pidApi.setSetpoint(targetSetpoint);
        } catch (error) {
          writeLog("error", "renderer.identification", "分阶段辨识结束后恢复目标值失败", {
            targetSetpoint,
            error: normalizeLogError(error)
          });
        }
      }
      return;
    }

    const targetOutput = Math.min(0.45, Math.max(0.12, state.openLoopDraft || 0.2));
    const captureDurationMs = clampAutoIdentificationCaptureMs(
      state.autoIdentificationCaptureMs
    );
    writeLog("info", "renderer.identification", "开始自动辨识", {
      targetOutput,
      captureDurationMs,
      openLoopDraft: state.openLoopDraft,
      applicationMode: state.applicationMode,
      connection: state.connection
    });
    set({
      identification: {
        status: "preparing",
        message: "正在切换开环模式并准备阶跃测试...",
        quality: undefined,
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
          message: `正在执行固定时长阶跃测试，输出 ${targetOutput.toFixed(
            3
          )}，预计采样 ${formatSeconds(captureDurationMs)}...`,
          quality: undefined,
          updatedAt: Date.now()
        },
        statusHint: `正在执行固定时长阶跃测试，输出 ${targetOutput.toFixed(
          3
        )}，预计采样 ${formatSeconds(captureDurationMs)}...`
      });

      const stepStartedAt = Date.now();
      await window.pidApi.setOpenLoopOutput(targetOutput);
      const captureStartedAt = Date.now();
      let samples = sampleWindow(stepStartedAt);

      while (Date.now() - captureStartedAt < captureDurationMs) {
        await sleep(AUTO_IDENTIFICATION_POLL_MS);
        samples = sampleWindow(stepStartedAt);

        const elapsedMs = Math.min(Date.now() - captureStartedAt, captureDurationMs);
        const waitMessage = `正在固定采样自动辨识数据：${formatSeconds(
          elapsedMs
        )} / ${formatSeconds(captureDurationMs)}...`;
        set({
          identification: {
            status: "running",
            message: waitMessage,
            updatedAt: Date.now()
          },
          statusHint: waitMessage
        });
      }

      samples = sampleWindow(stepStartedAt);
      const steadyState = detectStepSteadyState({
        samples,
        stepStartedAt
      });
      const quality: IdentificationQuality = {
        steady: steadyState.steady,
        reason: steadyState.reason,
        elapsedMs: steadyState.elapsedMs,
        observedAmplitude: Number(steadyState.observedAmplitude.toFixed(3)),
        captureDurationMs,
        message: ""
      };
      quality.message = identificationQualityMessage(quality);

      writeLog(
        quality.steady ? "info" : "warn",
        "renderer.identification",
        quality.steady ? "固定时长自动辨识采样已进入基本稳态" : "固定时长自动辨识采样未完全稳定",
        {
          targetOutput,
          captureDurationMs,
          steadyState,
          sampleCount: samples.length
        }
      );

      set({
        identification: {
          status: "analyzing",
          message: `固定采样完成，${quality.message}。正在分析响应曲线并计算 PID 初值...`,
          quality,
          updatedAt: Date.now()
        },
        statusHint: `固定采样完成，${quality.message}。正在分析响应曲线并计算 PID 初值...`
      });

      const result = estimatePidFromStepResponse({
        samples,
        stepStartedAt,
        stepOutput: targetOutput
      });
      writeLog("info", "renderer.identification", "自动辨识完成", {
        targetOutput,
        captureDurationMs,
        quality,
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
          quality,
          updatedAt: Date.now()
        },
        statusHint: "自动辨识完成，正在自动下发 PID 初值..."
      });

      const deliveredSession = await resolveDraftSend(sendingSession, {
        writable: get().connection.writable,
        write: (pid) => get().writePidAndRemember(pid)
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
            message: `自动辨识完成，已自动下发初始 PID。${quality.message}`,
            result,
            quality,
            updatedAt: Date.now()
          },
          statusHint: `自动辨识完成，已自动下发初始 PID。${quality.message}`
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
            message: `自动辨识完成，但自动下发失败：${deliveredSession.sendState.message}。${quality.message}`,
            result,
            quality,
            updatedAt: Date.now()
          },
          statusHint: `自动辨识完成，但自动下发失败：${deliveredSession.sendState.message}。${quality.message}`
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
          quality: undefined,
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
    set((state) => {
      const nextConfig = {
        ...state.optimization.config,
        [field]:
          field === "customScoreWeights"
            ? sanitizeCustomScoreWeights(value as OptimizationScoreWeights)
            : field === "stagedTuningPercentages"
              ? sanitizeStagedTuningPercentages(
                  value as Partial<OptimizationStagedTuningPercentages>
                )
              : field === "microAdjustmentPercent"
                ? sanitizeMicroAdjustmentPercent(value as number)
            : value
      } as OptimizationConfig;

      if (
        field === "advancedOptionsVisible" &&
        value === false &&
        nextConfig.scoreProfile === "custom"
      ) {
        nextConfig.scoreProfile = "conservative";
      }
      if (
        field === "scoreProfile" &&
        value === "custom" &&
        !nextConfig.advancedOptionsVisible
      ) {
        nextConfig.scoreProfile = "conservative";
      }
      if (state.applicationMode === "position-loop") {
        if (field === "targetSetpoint" || field === "maxStepDelta") {
          Object.assign(nextConfig, normalizePositionOptimizationConfig(nextConfig));
        }
      }

      nextConfig.customScoreWeights = sanitizeCustomScoreWeights(
        nextConfig.customScoreWeights
      );
      nextConfig.stagedTuningPercentages = sanitizeStagedTuningPercentages(
        nextConfig.stagedTuningPercentages
      );
      nextConfig.microAdjustmentPercent = sanitizeMicroAdjustmentPercent(
        nextConfig.microAdjustmentPercent
      );
      persistOptimizationPreferences(nextConfig);

      return {
        optimization: {
          ...state.optimization,
          config: nextConfig
        }
      };
    });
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

    const positionRangeError =
      state.applicationMode === "position-loop"
        ? validatePositionOptimizationConfig(state.optimization.config)
        : null;
    if (positionRangeError) {
      set({
        optimization: {
          ...state.optimization,
          status: "failed",
          activeTask: "step-test",
          message: positionRangeError,
          updatedAt: Date.now()
        },
        statusHint: positionRangeError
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
            resolveEffectivePid(state),
            MOCK_OPTIMIZATION_MIN_PID
          )
        : resolveEffectivePid(state)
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
      await get().writePidAndRemember(testPid);

      const settleStartResult = await window.pidApi.setSetpoint(centerSetpoint);
      const settleStartedAt = settleStartResult.acknowledgedAt ?? Date.now();
      let settleSamples = sampleWindow(settleStartedAt);
      const settleCaptureStartedAt = Date.now();
      const settleMessage = `正在采集中心目标基线：${centerSetpoint.toFixed(3)}...`;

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

      while (Date.now() - settleCaptureStartedAt < STEP_TEST_CENTER_CAPTURE_MS) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        settleSamples = sampleWindow(settleStartedAt);
      }
      writeLog("info", "renderer.optimization", "阶跃响应测试中心目标基线采集完成", {
        centerSetpoint,
        testTargets,
        pid: testPid,
        captureMs: STEP_TEST_CENTER_CAPTURE_MS,
        sampleCount: settleSamples.length
      });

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
        const waitMessage = `正在固定采集阶跃响应（${label} ${targetSetpoint.toFixed(3)}）...`;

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

        while (Date.now() - captureStartedAt < STEP_TEST_POINT_CAPTURE_MS) {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          await sleep(CLOSED_LOOP_POLL_MS);
          samples = sampleWindow(stepStartedAt);
        }
        writeLog("info", "renderer.optimization", "阶跃响应测试单段固定采集完成", {
          centerSetpoint,
          label,
          targetSetpoint,
          pid: testPid,
          captureMs: STEP_TEST_POINT_CAPTURE_MS,
          sampleCount: samples.length
        });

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
    ) ??
      (state.applicationMode === "position-loop"
        ? validatePositionOptimizationConfig(state.optimization.config)
        : null);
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
            resolveEffectivePid(state),
            MOCK_OPTIMIZATION_MIN_PID
          )
        : resolveEffectivePid(state)
    );
    const optimizationMinimumPid =
      state.connection.config?.path === MOCK_PORT_PATH
        ? MOCK_OPTIMIZATION_MIN_PID
        : { p: 0, i: 0, d: 0 };
    optimizationAbortRequested = false;
    const optimizationTargets = buildOptimizationTargets(state.optimization.config);
    const psoOptions = createDefaultPsoOptions(
      baselinePid,
      state.optimization.config.swarmSize,
      state.connection.config?.path === MOCK_PORT_PATH ? MOCK_OPTIMIZATION_MIN_PID : undefined
    );
    writeLog("info", "renderer.optimization", "开始闭环自动优化", {
      baselineSetpoint,
      targetSetpoint: state.optimization.config.targetSetpoint,
      optimizationTargets,
      psoOptions,
      config: state.optimization.config,
      strategy: state.optimization.config.strategy,
      scoreProfileLabel: getOptimizationScoreProfileLabel(
        state.optimization.config.scoreProfile
      ),
      baselinePid
    });

    const waitForClosedLoopResponse = async (
      targetSetpoint: number,
      phase: "baseline" | "trial",
      round: number,
      phaseLabel = phase === "baseline" ? "基线测试" : `PSO 第 ${round} 次迭代`,
      options: ClosedLoopCaptureOptions = {}
    ) => {
      const captureMs = options.captureMs ?? OPTIMIZATION_POINT_CAPTURE_MS;
      const minCaptureMs = Math.min(
        options.minCaptureMs ?? OPTIMIZATION_EARLY_CHECK_MIN_MS,
        captureMs
      );
      const tailDurationMs = options.tailDurationMs ?? OPTIMIZATION_EARLY_TAIL_MS;
      const earlyCompletion = options.earlyCompletion ?? true;
      const stepResult = await window.pidApi.setSetpoint(targetSetpoint);
      const stepStartedAt = stepResult.acknowledgedAt ?? Date.now();
      const captureStartedAt = Date.now();
      let samples = sampleWindow(stepStartedAt);
      let earlyStopReason: string | undefined;
      const waitMessage =
        captureMs < OPTIMIZATION_POINT_CAPTURE_MS
          ? `${phaseLabel}：正在快速预筛闭环响应...`
          : `${phaseLabel}：正在采集闭环响应...`;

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

      while (Date.now() - captureStartedAt < captureMs) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        samples = sampleWindow(stepStartedAt);

        const elapsedMs = Date.now() - captureStartedAt;
        if (elapsedMs < minCaptureMs) {
          continue;
        }

        if (options.rejectionReference) {
          try {
            const metrics = evaluateClosedLoopResponse({
              samples,
              stepStartedAt,
              targetSetpoint,
              tailDurationMs
            });
            const safety = assessOptimizationPrefilter(
              options.rejectionReference,
              metrics,
              state.optimization.config.scoreProfile,
              state.optimization.config.customScoreWeights
            );
            if (!safety.accepted) {
              writeLog("warn", "renderer.optimization", "闭环响应提前判定为高风险", {
                phase,
                round,
                phaseLabel,
                targetSetpoint,
                elapsedMs,
                metrics,
                referenceMetrics: options.rejectionReference,
                reason: safety.reason
              });
              throw new Error(safety.reason);
            }
          } catch (error) {
            if (error instanceof Error && error.message.startsWith("快速预筛未通过")) {
              throw error;
            }
          }
        }

        if (earlyCompletion) {
          const diagnostics = inspectClosedLoopSettling({
            samples,
            stepStartedAt,
            targetSetpoint,
            tailDurationMs
          });
          if (diagnostics.settled) {
            earlyStopReason = "响应已提前进入稳定区间";
            break;
          }
        }
      }
      writeLog("info", "renderer.optimization", "闭环响应采集完成", {
        phase,
        round,
        phaseLabel,
        targetSetpoint,
        captureMs,
        elapsedMs: Date.now() - captureStartedAt,
        earlyStopReason,
        sampleCount: samples.length
      });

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
      writeLog("info", "renderer.optimization", "开始回到中心目标并固定采集", {
        phase,
        round,
        phaseLabel,
        centerTarget: state.optimization.config.targetSetpoint,
        pid
      });

      await get().writePidAndRemember(pid);
      const setpointResult = await window.pidApi.setSetpoint(
        state.optimization.config.targetSetpoint
      );
      const observationStartedAt = setpointResult.acknowledgedAt ?? Date.now();
      const captureStartedAt = Date.now();
      let samples = sampleWindow(observationStartedAt);
      const waitMessage = `${phaseLabel}：正在固定采集中心目标...`;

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

      while (Date.now() - captureStartedAt < OPTIMIZATION_CENTER_CAPTURE_MS) {
        if (optimizationAbortRequested) {
          throw new Error("__OPTIMIZATION_STOPPED__");
        }

        await sleep(CLOSED_LOOP_POLL_MS);
        samples = sampleWindow(observationStartedAt);

        if (Date.now() - captureStartedAt < OPTIMIZATION_EARLY_CHECK_MIN_MS) {
          continue;
        }

        const diagnostics = inspectClosedLoopTracking({
          samples,
          observationStartedAt,
          targetSetpoint: state.optimization.config.targetSetpoint,
          tailDurationMs: OPTIMIZATION_EARLY_TAIL_MS
        });
        if (diagnostics.settled) {
          break;
        }
      }

      writeLog("info", "renderer.optimization", "中心目标固定采集完成", {
        phase,
        round,
        phaseLabel,
        centerTarget: state.optimization.config.targetSetpoint,
        pid,
        captureMs: OPTIMIZATION_CENTER_CAPTURE_MS,
        elapsedMs: Date.now() - captureStartedAt,
        sampleCount: samples.length
      });

      return {
        stepStartedAt: observationStartedAt,
        samples
      };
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

          const positionLabel = optimizationPositionLabel(index);
          const response = await waitForClosedLoopResponse(
            targetSetpoint,
            phase,
            round,
            phase === "baseline"
              ? `基线测试（${positionLabel}）`
              : `PSO 第 ${round} 次迭代（${positionLabel}）`,
            {
              rejectionReference:
                phase === "trial" ? baselineMetricsList?.[index] : undefined
            }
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
          scoreProfile: state.optimization.config.scoreProfile,
          customScoreWeights: state.optimization.config.customScoreWeights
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

      const prefilterTargetIndex =
        resolveOptimizationPrefilterTargetIndex(baselineMetricsList);
      const prefilterTargetSetpoint = optimizationTargets[prefilterTargetIndex]!;
      const prefilterPositionLabel = optimizationPositionLabel(prefilterTargetIndex);
      writeLog("info", "renderer.optimization", "已选择 PSO 快速预筛测试点", {
        prefilterTargetIndex,
        prefilterPositionLabel,
        prefilterTargetSetpoint,
        referenceMetrics: baselineMetricsList[prefilterTargetIndex]
      });

      const runCandidatePrefilter = async (
        round: number,
        particleIndex: number,
        particleId: string
      ): Promise<void> => {
        const response = await waitForClosedLoopResponse(
          prefilterTargetSetpoint,
          "trial",
          round,
          `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子快速预筛（${prefilterPositionLabel}）`,
          {
            captureMs: OPTIMIZATION_PREFILTER_CAPTURE_MS,
            minCaptureMs: OPTIMIZATION_EARLY_CHECK_MIN_MS,
            tailDurationMs: OPTIMIZATION_EARLY_TAIL_MS,
            earlyCompletion: false,
            rejectionReference: baselineMetricsList[prefilterTargetIndex]
          }
        );
        let metrics: PerformanceMetrics;
        try {
          metrics = evaluateClosedLoopResponse({
            samples: response.samples,
            stepStartedAt: response.stepStartedAt,
            targetSetpoint: prefilterTargetSetpoint,
            tailDurationMs: OPTIMIZATION_EARLY_TAIL_MS
          });
        } catch (error) {
          writeLog("warn", "renderer.optimization", "PSO 快速预筛采样不足，继续完整测试", {
            round,
            particleId,
            particleIndex: particleIndex + 1,
            prefilterTargetIndex,
            prefilterPositionLabel,
            prefilterTargetSetpoint,
            sampleCount: response.samples.length,
            error: normalizeLogError(error)
          });
          return;
        }
        const safety = assessOptimizationPrefilter(
          baselineMetricsList[prefilterTargetIndex]!,
          metrics,
          state.optimization.config.scoreProfile,
          state.optimization.config.customScoreWeights
        );
        if (!safety.accepted) {
          throw new Error(safety.reason);
        }

        writeLog("info", "renderer.optimization", "PSO 粒子快速预筛通过", {
          round,
          particleId,
          particleIndex: particleIndex + 1,
          prefilterTargetIndex,
          prefilterPositionLabel,
          prefilterTargetSetpoint,
          metrics,
          reason: safety.reason
        });
      };

      const runStagedPrefilter = async (
        round: number,
        stageLabel: string
      ): Promise<void> => {
        const response = await waitForClosedLoopResponse(
          prefilterTargetSetpoint,
          "trial",
          round,
          `${stageLabel}：快速预筛（${prefilterPositionLabel}）`,
          {
            captureMs: OPTIMIZATION_PREFILTER_CAPTURE_MS,
            minCaptureMs: OPTIMIZATION_EARLY_CHECK_MIN_MS,
            tailDurationMs: OPTIMIZATION_EARLY_TAIL_MS,
            earlyCompletion: false,
            rejectionReference: baselineMetricsList[prefilterTargetIndex]
          }
        );

        let metrics: PerformanceMetrics;
        try {
          metrics = evaluateClosedLoopResponse({
            samples: response.samples,
            stepStartedAt: response.stepStartedAt,
            targetSetpoint: prefilterTargetSetpoint,
            tailDurationMs: OPTIMIZATION_EARLY_TAIL_MS
          });
        } catch (error) {
          writeLog("warn", "renderer.optimization", "分阶段快速预筛采样不足，继续完整测试", {
            round,
            stageLabel,
            sampleCount: response.samples.length,
            error: normalizeLogError(error)
          });
          return;
        }

        const safety = assessOptimizationPrefilter(
          baselineMetricsList[prefilterTargetIndex]!,
          metrics,
          state.optimization.config.scoreProfile,
          state.optimization.config.customScoreWeights
        );
        if (!safety.accepted) {
          throw new Error(safety.reason);
        }
      };

      const evaluateStagedPid = async (
        candidate: PidValues,
        referencePid: PidValues,
        stageLabel: string,
        round: number
      ): Promise<PerformanceMetrics> => {
        await settleAtCenterTarget(
          referencePid,
          "trial",
          round,
          `${stageLabel}：候选预备`
        );
        await settleAtCenterTarget(
          candidate,
          "trial",
          round,
          `${stageLabel}：加载候选 PID`
        );
        await runStagedPrefilter(round, stageLabel);
        await settleAtCenterTarget(
          candidate,
          "trial",
          round,
          `${stageLabel}：预筛通过，回到中心目标`
        );

        return (await runThreePointEvaluation("trial", round, baselineMetricsList))
          .combinedMetrics;
      };

      const runStagedCandidate = async (
        candidate: PidValues,
        stageLabel: string,
        referencePid: PidValues,
        referenceMetrics: PerformanceMetrics,
        round: number,
        forceStageSeed = false
      ): Promise<{
        accepted: boolean;
        metrics: PerformanceMetrics;
        reason: string;
      }> => {
        let trialMetrics: PerformanceMetrics;
        let accepted = false;
        let reason = "";

        try {
          trialMetrics = await evaluateStagedPid(
            candidate,
            referencePid,
            stageLabel,
            round
          );
          if (forceStageSeed) {
            accepted = true;
            reason = `${stageLabel}：已作为分阶段整定起点，继续后续 I/D 调整`;
          } else {
            const acceptance = assessOptimizationCandidate(
              referenceMetrics,
              trialMetrics
            );
            accepted = acceptance.accepted;
            reason = accepted
              ? `${stageLabel}：${acceptance.reason}`
              : `${stageLabel}：${acceptance.reason}`;
          }
        } catch (error) {
          if (error instanceof Error && error.message === "__OPTIMIZATION_STOPPED__") {
            throw error;
          }

          trialMetrics = buildPenaltyMetrics(referenceMetrics.score);
          reason = `${stageLabel}：${
            error instanceof Error ? error.message : "未知错误"
          }，已回退`;
          writeLog("warn", "renderer.optimization", "分阶段候选 PID 测试失败", {
            round,
            stageLabel,
            candidate,
            error: normalizeLogError(error)
          });
        }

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
        writeLog("info", "renderer.optimization", "完成分阶段候选 PID 评分", {
          round,
          stageLabel,
          candidate,
          accepted,
          reason,
          trialMetrics,
          referenceMetrics,
          bestMetrics
        });

        return {
          accepted,
          metrics: trialMetrics,
          reason
        };
      };

      const runStagedOptimization = async (): Promise<void> => {
        let stagePid = clonePid(baselinePid);
        let stageMetrics = baselineMetrics!;
        const {
          stagedTuningPercentages,
          microAdjustmentPercent
        } = resolveEffectiveStagedTuningSettings(
          state.optimization.config
        );

        const testCandidate = async (
          rawCandidate: PidValues,
          stageLabel: string,
          forceStageSeed = false
        ): Promise<void> => {
          if (optimizationAbortRequested) {
            throw new Error("__OPTIMIZATION_STOPPED__");
          }

          const candidate = clampPidForOptimization(
            rawCandidate,
            optimizationMinimumPid
          );
          if (pidKey(candidate) === pidKey(stagePid) && !forceStageSeed) {
            return;
          }

          completedRounds += 1;
          const result = await runStagedCandidate(
            candidate,
            stageLabel,
            stagePid,
            stageMetrics,
            completedRounds,
            forceStageSeed
          );

          if (result.accepted) {
            stagePid = clonePid(candidate);
            stageMetrics = result.metrics;
            acceptedTrials += 1;

            const globalAcceptance = assessOptimizationCandidate(
              bestMetrics!,
              result.metrics
            );
            if (globalAcceptance.accepted) {
              bestPid = clonePid(candidate);
              bestMetrics = result.metrics;
              writeLog("info", "renderer.optimization", "分阶段整定刷新全局最佳 PID", {
                stageLabel,
                bestPid,
                bestMetrics,
                reason: globalAcceptance.reason
              });
            }
          } else {
            await get().writePidAndRemember(stagePid);
          }
        };

        const pCandidates = uniquePidCandidates(
          generateStagedProportionalCandidates(
            stagePid,
            optimizationMinimumPid,
            buildStagedTuningRatios(stagedTuningPercentages.p)
          )
        );
        for (const candidate of pCandidates) {
          await testCandidate(candidate, "P 阶段：保留 I/D，只调整比例增益");
        }

        const iSeeds = uniquePidCandidates(
          generateStagedIntegralCandidates(
            stagePid,
            optimizationMinimumPid,
            buildStagedTuningRatios(stagedTuningPercentages.i)
          )
        );
        for (const candidate of iSeeds) {
          await testCandidate(candidate, "I 阶段：微调积分增益消除静差");
        }

        if (stageMetrics.overshoot > 0.025 || stageMetrics.controlRipple > baselineMetrics!.controlRipple * 1.1) {
          const dSeeds = uniquePidCandidates(
            generateStagedDerivativeCandidates(
              stagePid,
              optimizationMinimumPid,
              buildStagedTuningRatios(stagedTuningPercentages.d)
            )
          );
          for (const candidate of dSeeds) {
            await testCandidate(candidate, "D 阶段：微调微分增益压制超调");
          }
        }

        const microCandidates = uniquePidCandidates(
          generateStagedMicroAdjustmentCandidates(
            stagePid,
            optimizationMinimumPid,
            microAdjustmentPercent
          ).map((candidate) =>
            clampPidForOptimization(candidate, optimizationMinimumPid)
          )
        );
        for (const candidate of microCandidates) {
          await testCandidate(candidate, "小范围微调：最终保守细调");
        }

        await get().writePidAndRemember(bestPid);
      };

      if (state.optimization.config.strategy === "staged") {
        await runStagedOptimization();
      } else {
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
              message: `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子：${formatFloatValue(candidate.p)} / ${formatFloatValue(candidate.i)} / ${formatFloatValue(candidate.d)}`,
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

          const currentBestMetrics = bestMetrics!;
          const currentBestScore = currentBestMetrics.score;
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
            await runCandidatePrefilter(round, particleIndex, particle.id);
            await settleAtCenterTarget(
              candidate,
              "trial",
              round,
              `PSO 第 ${round} 次迭代，第 ${particleIndex + 1}/${swarm.length} 个粒子预筛通过，回到中心目标`
            );
            trialMetrics = (
              await runThreePointEvaluation("trial", round, baselineMetricsList)
            ).combinedMetrics;
            const acceptance = assessOptimizationCandidate(
              currentBestMetrics,
              trialMetrics
            );
            accepted = acceptance.accepted;
            reason = acceptance.reason;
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
            index === particleIndex
              ? accepted
                ? recordPsoParticleScore(entry, trialMetrics.score)
                : {
                    ...entry,
                    position: clonePid(bestPid),
                    velocity: { p: 0, i: 0, d: 0 },
                    bestPosition: clonePid(bestPid),
                    bestScore: currentBestScore
                  }
              : entry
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
            await get().writePidAndRemember(bestPid);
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
      }

      if (!baselineMetrics || !bestMetrics) {
        throw new Error("闭环自动优化基线结果缺失");
      }

      const finalBaselineMetrics = baselineMetrics;
      const finalBestMetrics = bestMetrics;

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
            baselineMetrics: finalBaselineMetrics,
            bestMetrics: finalBestMetrics,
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
        baselineMetrics: finalBaselineMetrics,
        bestMetrics: finalBestMetrics,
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
          await get().writePidAndRemember(bestPid);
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
    const state = get();
    const previousMode = state.applicationMode;
    const previousOptimization = state.optimization;
    const modeLabel = applicationModeLabel(mode);
    const nextOptimization =
      mode === "position-loop"
        ? {
            ...state.optimization,
            config: normalizePositionOptimizationConfig(state.optimization.config)
          }
        : state.optimization;
    set({
      applicationMode: mode,
      optimization: nextOptimization,
      autoIdentificationCaptureMs: resolveAutoIdentificationCaptureMs(mode),
      statusHint: state.connection.writable
        ? `正在切换到${modeLabel}...`
        : `已切换到${modeLabel}`
    });

    try {
      if (state.connection.writable) {
        const result = await window.pidApi.setDeviceApplicationMode(mode);
        writeLog("info", "renderer.applicationMode", "设备已确认应用背景模式", {
          mode,
          result
        });
      }
      await window.pidApi.setApplicationMode(mode);
      writeLog("info", "renderer.applicationMode", "已保存应用背景模式", {
        mode
      });
      set({
        statusHint: state.connection.writable
          ? `已切换并同步到${modeLabel}`
          : `已切换到${modeLabel}`
      });
    } catch (error) {
      writeLog("error", "renderer.applicationMode", "切换应用背景模式失败", {
        mode,
        error: normalizeLogError(error)
      });
      set({
        applicationMode: previousMode,
        optimization: previousOptimization,
        autoIdentificationCaptureMs: resolveAutoIdentificationCaptureMs(previousMode),
        statusHint: error instanceof Error ? error.message : "切换应用背景模式失败"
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
    const { applicationMode, connectionConfig } = get();
    const connection = await window.pidApi.openConnection(
      connectionConfig,
      applicationMode
    );
    set({
      connection,
      statusHint: connection.message
    });
  },

  async closeConnection() {
    const connection = await window.pidApi.closeConnection();
    set({ connection });
  },

  async reconnect() {
    const { applicationMode } = get();
    const connection = await window.pidApi.reconnect(applicationMode);
    set({ connection });
    set({
      statusHint: connection.message
    });
  },

  async writePidAndRemember(pid) {
    const result = await window.pidApi.writePid(pid);
    latestLocalPidWriteAt = result.acknowledgedAt ?? Date.now();
    set((state) => ({
      pidSession: {
        ...state.pidSession,
        appliedPid: clonePid(pid)
      }
    }));
    return result;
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

    const positionRangeError =
      state.applicationMode === "position-loop" ? validatePositionSetpoint(value) : null;
    if (positionRangeError) {
      writeLog("warn", "renderer.control", "位置环目标角度超出范围，拒绝下发", {
        value,
        min: POSITION_ANGLE_MIN,
        max: POSITION_ANGLE_MAX
      });
      set({
        statusHint: positionRangeError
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
      write: (pid) => get().writePidAndRemember(pid)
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
