export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed";

export interface SerialPortOption {
  path: string;
  manufacturer?: string;
  friendlyName: string;
  mock?: boolean;
}

export interface PortConfig {
  path: string;
  baudRate: number;
  dataBits: 7 | 8;
  stopBits: 1 | 2;
  parity: "none" | "even" | "odd";
}

export interface PidValues {
  p: number;
  i: number;
  d: number;
}

export interface ParsedSample {
  sampleTimestampMs: number;
  target: number;
  actual: number;
  input: number;
  error: number;
  reportedPid?: PidValues;
  receivedAt: number;
}

export interface ParserStats {
  validFrames: number;
  anomalyCount: number;
  truncatedFrames: number;
  discardedBytes: number;
}

export type ApplicationMode = "speed-loop" | "position-loop";

export type ControlMode = "closed" | "open";

export interface ControlSnapshot {
  mode: ControlMode;
  output: number;
  message: string;
  updatedAt?: number;
}

export type IdentificationStatus =
  | "idle"
  | "preparing"
  | "running"
  | "analyzing"
  | "success"
  | "failed";

export interface IdentificationResult {
  recommendedPid: PidValues;
  stepOutput: number;
  initialValue: number;
  finalValue: number;
  processGain: number;
  deadTimeMs: number;
  timeConstantMs: number;
}

export interface IdentificationQuality {
  steady: boolean;
  reason: string;
  elapsedMs: number;
  observedAmplitude: number;
  captureDurationMs: number;
  message: string;
}

export interface IdentificationSession {
  status: IdentificationStatus;
  message: string;
  result?: IdentificationResult;
  quality?: IdentificationQuality;
  updatedAt?: number;
}

export type OptimizationStatus =
  | "idle"
  | "preparing"
  | "step-testing"
  | "baseline"
  | "trial"
  | "evaluating"
  | "rolling_back"
  | "success"
  | "failed"
  | "stopped";

export interface PerformanceMetrics {
  itae: number;
  overshoot: number;
  settlingTimeMs: number;
  steadyError: number;
  controlRipple: number;
  score: number;
}

export interface StepResponseMetrics {
  itae: number;
  overshoot: number;
  settlingTimeMs: number;
  steadyError: number;
  controlRipple: number;
}

export type OptimizationScoreProfile =
  | "balanced"
  | "conservative"
  | "actuator-friendly";

export type OptimizationStrategy = "staged" | "pso";

export interface OptimizationScoreWeights {
  itae: number;
  overshoot: number;
  settlingTime: number;
  steadyError: number;
  controlRipple: number;
}

export interface OptimizationConfig {
  targetSetpoint: number;
  maxStepDelta: number;
  swarmSize: number;
  maxRounds: number;
  scoreProfile: OptimizationScoreProfile;
  strategy: OptimizationStrategy;
}

export interface OptimizationTrialResult {
  pid: PidValues;
  metrics: PerformanceMetrics;
  accepted: boolean;
  reason: string;
}

export interface OptimizationResult {
  bestPid: PidValues;
  baselinePid: PidValues;
  baselineMetrics: PerformanceMetrics;
  bestMetrics: PerformanceMetrics;
  roundsCompleted: number;
  acceptedTrials: number;
}

export interface StepResponsePointResult {
  label: string;
  targetSetpoint: number;
  metrics: StepResponseMetrics;
}

export interface StepResponseTestResult {
  centerSetpoint: number;
  targets: [number, number, number];
  pid: PidValues;
  points: StepResponsePointResult[];
  summaryMetrics: StepResponseMetrics;
  updatedAt?: number;
}

export interface OptimizationSession {
  status: OptimizationStatus;
  activeTask?: "step-test" | "optimization";
  message: string;
  config: OptimizationConfig;
  baselineSetpoint?: number;
  round: number;
  result?: OptimizationResult;
  latestTrial?: OptimizationTrialResult;
  stepTest?: StepResponseTestResult;
  updatedAt?: number;
}

export interface SerialTraceEntry {
  id: string;
  direction: "rx" | "tx";
  label: string;
  text: string;
  hex: string;
  byteLength: number;
  recordedAt: number;
}

export interface ConnectionSnapshot {
  state: ConnectionState;
  message: string;
  writable: boolean;
  config?: PortConfig;
}

export interface CommandWriteResult {
  ok: boolean;
  message: string;
  acknowledgedAt?: number;
}

export interface PidWriteResult extends CommandWriteResult {}

export interface StoredSettings {
  recentConnection?: PortConfig;
  lastAppliedPid?: PidValues;
  applicationMode?: ApplicationMode;
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogStatus {
  filePath: string;
  directoryPath: string;
}

export interface LogFileSnapshot {
  filePath: string;
  content: string;
  byteLength: number;
  lineCount: number;
  updatedAt?: number;
}

export interface PidSendState {
  status: "idle" | "sending" | "success" | "failed";
  message: string;
  updatedAt?: number;
}

export interface PidSessionState {
  draftPid: PidValues;
  appliedPid: PidValues;
  sendState: PidSendState;
}

export interface ProtocolFrame {
  kind: "feedback" | "ack";
  payload: string;
}

export interface FeedbackFrameData {
  kind: "feedback";
  sampleTimestampMs: number;
  target: number;
  actual: number;
  input: number;
  error: number;
  reportedPid?: PidValues;
}

export interface AckFrameData {
  kind: "ack";
  command: string;
  ok: boolean;
  value: number;
  sequence: number;
}

export interface ParserPushResult {
  samples: ParsedSample[];
  acknowledgements: AckFrameData[];
  stats: ParserStats;
}

export interface DeliveryTransport {
  writable: boolean;
  write(pid: PidValues): Promise<PidWriteResult>;
}

export interface PersistedReplaySample {
  target: number;
  actual: number;
}
