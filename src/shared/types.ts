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
  target: number;
  actual: number;
  input: number;
  error: number;
  receivedAt: number;
}

export interface ParserStats {
  validFrames: number;
  anomalyCount: number;
  truncatedFrames: number;
  discardedBytes: number;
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

export interface PidWriteResult {
  ok: boolean;
  message: string;
  acknowledgedAt?: number;
}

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
  target: number;
  actual: number;
  input: number;
  error: number;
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
