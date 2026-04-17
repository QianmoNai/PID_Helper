import { create } from "zustand";
import { RollingSampleBuffer } from "@shared/rolling-buffer";
import { MOCK_PORT_PATH } from "@shared/constants";
import {
  createPidSessionState,
  createSendingState,
  restoreAppliedPid,
  sendDraftPid as resolveDraftSend,
  updateDraftPid
} from "@shared/pid-session";
import type {
  ConnectionSnapshot,
  ParsedSample,
  ParserStats,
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
  parserStats: ParserStats;
  latestSample?: ParsedSample;
  displayedSamples: ParsedSample[];
  pidSession: PidSessionState;
  statusHint: string;
  bootstrap(): Promise<void>;
  refreshPorts(): Promise<void>;
  openTraceWindow(): Promise<void>;
  setConnectionField<K extends keyof PortConfig>(field: K, value: PortConfig[K]): void;
  openConnection(): Promise<void>;
  closeConnection(): Promise<void>;
  reconnect(): Promise<void>;
  setDraftField(field: "p" | "i" | "d", value: number): void;
  restoreApplied(): void;
  sendDraft(): Promise<void>;
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  bootstrapped: false,
  bootstrapError: undefined,
  ports: [],
  connectionConfig: defaultConnectionConfig,
  connection: defaultConnection,
  parserStats: defaultParserStats,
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

      const [settings, ports, connection] = await Promise.all([
        window.pidApi.getSettings(),
        window.pidApi.listPorts(),
        window.pidApi.getConnectionSnapshot()
      ]);

      const nextConnectionConfig = settings.recentConnection ?? defaultConnectionConfig;
      const nextPidSession = createPidSessionState(settings.lastAppliedPid);
      set({
        bootstrapped: true,
        bootstrapError: undefined,
        ports,
        connection,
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
            displayedSamples: [],
            latestSample: undefined
          });
        }
      });

      const unsubscribeSample = window.pidApi.onSample((sample) => {
        rollingBuffer.append(sample);
        set({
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
