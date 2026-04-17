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

export interface IdentificationSession {
  status: IdentificationStatus;
  message: string;
  result?: IdentificationResult;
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
  reportedPid: PidValues;
}

export interface AckFrameData {
  kind: "ack";
  command: string;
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
