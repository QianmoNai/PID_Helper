import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@renderer/state/session-store";
import { MOCK_PORT_PATH } from "@shared/constants";
import type { ConnectionSnapshot, PortConfig } from "@shared/types";

const mockConfig: PortConfig = {
  path: MOCK_PORT_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: "none"
};

const disconnectedConnection: ConnectionSnapshot = {
  state: "disconnected",
  message: "尚未连接串口",
  writable: false
};

const connectedConnection: ConnectionSnapshot = {
  state: "connected",
  message: "已连接 MOCK:REPLAY",
  writable: true,
  config: mockConfig
};

const createPidApiMock = () => ({
  setApplicationMode: vi.fn().mockResolvedValue({
    applicationMode: "position-loop"
  }),
  setDeviceApplicationMode: vi.fn().mockResolvedValue({
    ok: true,
    message: "设备已切换到位置环 PID 调节模式",
    acknowledgedAt: 123
  }),
  openConnection: vi.fn().mockResolvedValue(connectedConnection),
  reconnect: vi.fn().mockResolvedValue(connectedConnection),
  writeLog: vi.fn().mockResolvedValue(true)
});

describe("application mode state flow", () => {
  let pidApi: ReturnType<typeof createPidApiMock>;

  beforeEach(() => {
    pidApi = createPidApiMock();
    vi.stubGlobal("window", {
      pidApi
    });
    useSessionStore.setState({
      applicationMode: "speed-loop",
      autoIdentificationCaptureMs: 3_000,
      connection: disconnectedConnection,
      connectionConfig: mockConfig,
      statusHint: ""
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("saves local mode only when the serial connection is offline", async () => {
    await useSessionStore.getState().setApplicationMode("position-loop");

    expect(pidApi.setDeviceApplicationMode).not.toHaveBeenCalled();
    expect(pidApi.setApplicationMode).toHaveBeenCalledWith("position-loop");
    expect(useSessionStore.getState().applicationMode).toBe("position-loop");
  });

  it("waits for device ACK before saving mode when connected", async () => {
    useSessionStore.setState({
      connection: connectedConnection
    });

    await useSessionStore.getState().setApplicationMode("position-loop");

    expect(pidApi.setDeviceApplicationMode).toHaveBeenCalledWith("position-loop");
    expect(pidApi.setApplicationMode).toHaveBeenCalledWith("position-loop");
    expect(pidApi.setDeviceApplicationMode.mock.invocationCallOrder[0]).toBeLessThan(
      pidApi.setApplicationMode.mock.invocationCallOrder[0]
    );
    expect(useSessionStore.getState().applicationMode).toBe("position-loop");
  });

  it("rolls back the UI mode when the connected device rejects the switch", async () => {
    useSessionStore.setState({
      connection: connectedConnection
    });
    pidApi.setDeviceApplicationMode.mockRejectedValueOnce(new Error("等待设备 ACK 超时"));

    await useSessionStore.getState().setApplicationMode("position-loop");

    expect(pidApi.setApplicationMode).not.toHaveBeenCalled();
    expect(useSessionStore.getState().applicationMode).toBe("speed-loop");
    expect(useSessionStore.getState().statusHint).toBe("等待设备 ACK 超时");
  });

  it("syncs the saved mode after a successful connection", async () => {
    useSessionStore.setState({
      applicationMode: "position-loop"
    });

    await useSessionStore.getState().openConnection();

    expect(pidApi.openConnection).toHaveBeenCalledWith(mockConfig, "position-loop");
    expect(pidApi.setDeviceApplicationMode).not.toHaveBeenCalled();
    expect(useSessionStore.getState().connection).toEqual(connectedConnection);
  });

  it("passes the current mode when reconnecting", async () => {
    useSessionStore.setState({
      applicationMode: "position-loop",
      connection: {
        state: "failed",
        message: "串口已断开",
        writable: false,
        config: mockConfig
      }
    });

    await useSessionStore.getState().reconnect();

    expect(pidApi.reconnect).toHaveBeenCalledWith("position-loop");
    expect(pidApi.setDeviceApplicationMode).not.toHaveBeenCalled();
    expect(useSessionStore.getState().connection).toEqual(connectedConnection);
  });

  it("surfaces the connection failure when automatic mode sync fails", async () => {
    const failedConnection: ConnectionSnapshot = {
      state: "failed",
      message: "串口已打开，但应用背景同步失败：设备拒绝执行 APPMODE 命令",
      writable: false,
      config: mockConfig
    };
    pidApi.openConnection.mockResolvedValueOnce(failedConnection);

    await useSessionStore.getState().openConnection();

    expect(pidApi.openConnection).toHaveBeenCalledWith(mockConfig, "speed-loop");
    expect(useSessionStore.getState().connection).toEqual(failedConnection);
    expect(useSessionStore.getState().statusHint).toContain("应用背景同步失败");
  });

  it("blocks auto identification in position-loop mode", async () => {
    useSessionStore.setState({
      applicationMode: "position-loop",
      connection: connectedConnection,
      statusHint: ""
    });

    await useSessionStore.getState().runAutoIdentification();

    expect(useSessionStore.getState().identification).toMatchObject({
      status: "failed",
      message: "位置环背景下不启用自动辨识，请使用阶跃响应测试或闭环自动优化"
    });
    expect(useSessionStore.getState().statusHint).toBe(
      "位置环背景下不启用自动辨识，请使用阶跃响应测试或闭环自动优化"
    );
    expect(pidApi.writeLog).toHaveBeenCalledWith(
      "warn",
      "renderer.identification",
      "位置环背景下不启用自动辨识，请使用阶跃响应测试或闭环自动优化",
      undefined
    );
  });
});
