import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SerialService } from "@main/serial-service";
import { MOCK_PORT_PATH } from "@shared/constants";
import { SettingsRepository } from "@main/settings-repository";
import { detectStepSteadyState } from "@shared/pid-identification";
import type {
  ApplicationMode,
  ConnectionSnapshot,
  ParsedSample,
  PortConfig
} from "@shared/types";
import { parseControlCommandFrame } from "@shared/control-protocol";
import { buildAckFrame, buildTelemetryFrame } from "@shared/float-protocol";

const mockConfig: PortConfig = {
  path: MOCK_PORT_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: "none"
};

type SerialServiceTestInternals = {
  activeSession?: {
    config: PortConfig;
    close(): Promise<void>;
    write(data: Buffer): Promise<void>;
    isOpen(): boolean;
    applicationMode?: string;
  };
  handleData(chunk: Buffer): void;
};

const serviceInternals = (service: SerialService): SerialServiceTestInternals =>
  service as unknown as SerialServiceTestInternals;

const openMockConnection = async (
  service: SerialService,
  mode: ApplicationMode = "speed-loop"
): Promise<ConnectionSnapshot> => {
  const openPromise = service.openConnection(mockConfig, false, mode);
  await vi.waitFor(() => {
    expect(
      service
        .getTraceHistory()
        .some((entry) => entry.text.includes("command: APPMODE"))
    ).toBe(true);
  });
  await vi.advanceTimersByTimeAsync(260);
  return openPromise;
};

describe("SerialService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
  });

  it("replays mock samples through the parser for end-to-end validation", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: Array<{
      target: number;
      actual: number;
      input: number;
      error: number;
      reportedPid?: ParsedSample["reportedPid"];
    }> = [];

    service.on("sample", (sample) => {
      samples.push({
        target: sample.target,
        actual: sample.actual,
        input: sample.input,
        error: sample.error,
        reportedPid: sample.reportedPid
      });
    });

    const snapshot = await openMockConnection(service);
    await vi.advanceTimersByTimeAsync(260);

    expect(snapshot.state).toBe("connected");
    expect(samples.length).toBeGreaterThan(0);
    expect(samples[0]?.input).toBeTypeOf("number");
    expect(samples[0]?.error).toBeTypeOf("number");
    expect(samples[0]?.reportedPid).toEqual({
      p: 1.2,
      i: 0.35,
      d: 0.08
    });

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("syncs the requested application mode before reporting the connection writable", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));

    const snapshot = await openMockConnection(service, "position-loop");

    expect(snapshot).toMatchObject({
      state: "connected",
      writable: true,
      message: expect.stringContaining("位置环 PID 调节模式")
    });
    expect(
      service
        .getTraceHistory()
        .some(
          (entry) =>
            entry.label === "TX 应用背景" &&
            entry.text.includes("applicationMode: position-loop")
        )
    ).toBe(true);

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("does not miss an ACK that arrives during the same write cycle", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    internals.activeSession = {
      config: mockConfig,
      close: async () => undefined,
      write: async () => {
        internals.handleData(buildAckFrame("PID"));
      },
      isOpen: () => true
    };

    await expect(
      service.writePid({
        p: 1.2,
        i: 0.4,
        d: 0.08
      })
    ).resolves.toMatchObject({
      ok: true,
      message: "设备已确认 PID 参数"
    });

    await cleanupSettingsDir(settingsPath);
  });

  it("ignores an ACK with the wrong sequence until the matching ACK arrives", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    internals.activeSession = {
      config: mockConfig,
      close: async () => undefined,
      write: async () => {
        internals.handleData(buildAckFrame("PID", true, 0, 99));
        internals.handleData(buildAckFrame("PID", true, 0, 0));
      },
      isOpen: () => true
    };

    await expect(
      service.writePid({
        p: 1.2,
        i: 0.4,
        d: 0.08
      })
    ).resolves.toMatchObject({
      ok: true,
      message: "设备已确认 PID 参数"
    });

    await cleanupSettingsDir(settingsPath);
  });

  it("sends PID writes with the fixed-header float32 control protocol", async () => {
    const settingsPath = await createTempSettingsPath();
    let capturedWrite: Buffer | undefined;
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    internals.activeSession = {
      config: mockConfig,
      close: async () => undefined,
      write: async (data: Buffer) => {
        capturedWrite = Buffer.from(data);
        internals.handleData(buildAckFrame("PID"));
      },
      isOpen: () => true
    };

    await service.writePid({
      p: 1.2345,
      i: 0.0678,
      d: 0.0091
    });

    const parsed = parseControlCommandFrame(capturedWrite ?? Buffer.alloc(0));
    expect(parsed).toMatchObject({
      command: "PID",
      sequence: 0
    });
    expect(parsed?.args[0]).toBeCloseTo(1.2345, 6);
    expect(parsed?.args[1]).toBeCloseTo(0.0678, 6);
    expect(parsed?.args[2]).toBeCloseTo(0.0091, 6);

    await cleanupSettingsDir(settingsPath);
  });

  it("sends application mode writes with the fixed-header float32 control protocol", async () => {
    const settingsPath = await createTempSettingsPath();
    let capturedWrite: Buffer | undefined;
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    internals.activeSession = {
      config: mockConfig,
      close: async () => undefined,
      write: async (data: Buffer) => {
        capturedWrite = Buffer.from(data);
        internals.handleData(buildAckFrame("APPMODE", true, 1, 0));
      },
      isOpen: () => true
    };

    await expect(service.setApplicationMode("position-loop")).resolves.toMatchObject({
      ok: true,
      message: "设备已切换到位置环 PID 调节模式"
    });

    const parsed = parseControlCommandFrame(capturedWrite ?? Buffer.alloc(0));
    expect(parsed).toMatchObject({
      command: "APPMODE",
      sequence: 0
    });
    expect(parsed?.args[0]).toBeCloseTo(1, 6);
    expect(parsed?.args[1]).toBeCloseTo(0, 6);
    expect(parsed?.args[2]).toBeCloseTo(0, 6);

    await cleanupSettingsDir(settingsPath);
  });

  it("stores parsed RX traces as feedback data and response data", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    internals.handleData(buildTelemetryFrame([1234, 11.75, 12.5, 0.375, 0.75, 1.2, 0.35, 0.08]));
    internals.handleData(buildAckFrame("MODE", true, 1, 3));

    const history = service.getTraceHistory();
    expect(history[0]).toMatchObject({
      direction: "rx",
      label: "反馈数据"
    });
    expect(history[0]?.text).toContain("timestamp_ms: 1234");
    expect(history[0]?.text).toContain("actual: 11.750");

    expect(history[1]).toMatchObject({
      direction: "rx",
      label: "回应数据"
    });
    expect(history[1]?.text).toContain("command: MODE");
    expect(history[1]?.text).toContain("seq: 3");

    await cleanupSettingsDir(settingsPath);
  });

  it("stores parsed TX traces instead of escaped command bytes", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    internals.activeSession = {
      config: mockConfig,
      close: async () => undefined,
      write: async () => {
        internals.handleData(buildAckFrame("PID", true, 0, 0));
      },
      isOpen: () => true
    };

    await service.writePid({
      p: 1.2345,
      i: 0.0678,
      d: 0.0091
    });

    const history = service.getTraceHistory();
    expect(history[0]).toMatchObject({
      direction: "tx",
      label: "TX PID"
    });
    expect(history[0]?.text).toContain("command: PID");
    expect(history[0]?.text).toContain("seq: 0");
    expect(history[0]?.text).toContain("p: 1.234500");
    expect(history[0]?.text).not.toContain("\\xAA");

    await cleanupSettingsDir(settingsPath);
  });

  it("updates the reported PID in mock feedback after an acknowledged write", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await openMockConnection(service);
    await vi.advanceTimersByTimeAsync(260);

    const writePromise = service.writePid({
      p: 2.5,
      i: 0.8,
      d: 0.12
    });
    await vi.advanceTimersByTimeAsync(260);
    await writePromise;
    await vi.advanceTimersByTimeAsync(260);

    expect(samples.at(-1)?.reportedPid).toEqual({
      p: 2.5,
      i: 0.8,
      d: 0.12
    });

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("supports the open-loop preparation commands needed by future auto tuning", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const controlSnapshots: Array<{ mode: string; output: number }> = [];
    const samples: Array<{ actual: number; input: number }> = [];

    service.on("control", (snapshot) => {
      controlSnapshots.push({
        mode: snapshot.mode,
        output: snapshot.output
      });
    });
    service.on("sample", (sample) => {
      samples.push({
        actual: sample.actual,
        input: sample.input
      });
    });

    await openMockConnection(service);
    const openPromise = service.setControlMode("open");
    await vi.advanceTimersByTimeAsync(250);
    await expect(openPromise).resolves.toMatchObject({
      ok: true,
      message: "设备已进入开环模式"
    });
    const outputPromise = service.setOpenLoopOutput(0.24);
    await vi.advanceTimersByTimeAsync(250);
    await expect(outputPromise).resolves.toMatchObject({
      ok: true,
      message: "设备已应用固定输出 0.240"
    });

    await vi.advanceTimersByTimeAsync(360);

    expect(controlSnapshots.some((snapshot) => snapshot.mode === "open")).toBe(true);
    expect(controlSnapshots.some((snapshot) => snapshot.output === 0.24)).toBe(true);
    expect(samples.some((sample) => sample.actual > 0)).toBe(true);
    expect(samples.some((sample) => sample.input > 0)).toBe(true);

    const closePromise = service.setControlMode("closed");
    await vi.advanceTimersByTimeAsync(250);
    await expect(closePromise).resolves.toMatchObject({
      ok: true,
      message: "设备已恢复闭环模式"
    });

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("acknowledges application mode changes in the mock device", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const internals = serviceInternals(service);

    await openMockConnection(service);

    const modePromise = service.setApplicationMode("position-loop");
    await vi.advanceTimersByTimeAsync(260);
    await expect(modePromise).resolves.toMatchObject({
      ok: true,
      message: "设备已切换到位置环 PID 调节模式"
    });

    expect(internals.activeSession?.applicationMode).toBe("position-loop");

    const history = service.getTraceHistory();
    expect(history.some((entry) => entry.text.includes("command: APPMODE"))).toBe(true);
    expect(history.some((entry) => entry.text.includes("value: 1"))).toBe(true);

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("supports setting a closed-loop target value for optimization tests", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await openMockConnection(service);
    await vi.advanceTimersByTimeAsync(260);

    const setpointPromise = service.setSetpoint(24);
    await vi.advanceTimersByTimeAsync(260);
    await expect(setpointPromise).resolves.toMatchObject({
      ok: true,
      message: "设备已应用目标值 24.000"
    });
    await vi.advanceTimersByTimeAsync(900);

    expect(samples.some((sample) => Math.abs(sample.target - 24) < 0.001)).toBe(true);

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("rejects out-of-range position-loop setpoints", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));

    await openMockConnection(service);
    const modePromise = service.setApplicationMode("position-loop");
    await vi.advanceTimersByTimeAsync(260);
    await expect(modePromise).resolves.toMatchObject({
      ok: true,
      message: "设备已切换到位置环 PID 调节模式"
    });

    await expect(service.setSetpoint(181)).rejects.toThrow(
      "位置环目标角度必须在 -180° ~ 180° 范围内"
    );

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("can overshoot the target in closed loop when the PID is more aggressive", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await openMockConnection(service);
    await vi.advanceTimersByTimeAsync(260);

    const pidPromise = service.writePid({
      p: 3.2,
      i: 1.1,
      d: 0.22
    });
    await vi.advanceTimersByTimeAsync(260);
    await pidPromise;

    const targetSetpoint = 28;
    const setpointPromise = service.setSetpoint(targetSetpoint);
    await vi.advanceTimersByTimeAsync(260);
    await setpointPromise;
    await vi.advanceTimersByTimeAsync(5_000);

    const targetSamples = samples.filter(
      (sample) => Math.abs(sample.target - targetSetpoint) < 0.001
    );
    expect(targetSamples.length).toBeGreaterThan(0);
    expect(targetSamples.some((sample) => sample.actual > targetSetpoint + 0.2)).toBe(true);

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("keeps the mock closed-loop tail error small near the target with the default PID", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await openMockConnection(service);
    await vi.advanceTimersByTimeAsync(260);

    const targetSetpoint = 24;
    const setpointPromise = service.setSetpoint(targetSetpoint);
    await vi.advanceTimersByTimeAsync(260);
    await setpointPromise;
    await vi.advanceTimersByTimeAsync(5_000);

    const targetSamples = samples.filter(
      (sample) => Math.abs(sample.target - targetSetpoint) < 0.001
    );
    const tailSamples = targetSamples.slice(-8);
    const averageTailError =
      tailSamples.reduce((sum, sample) => sum + Math.abs(sample.target - sample.actual), 0) /
      tailSamples.length;

    expect(tailSamples).toHaveLength(8);
    expect(averageTailError).toBeLessThan(0.2);

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });

  it("settles the mock open-loop response enough for steady-state based identification", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await openMockConnection(service);
    const openPromise = service.setControlMode("open");
    await vi.advanceTimersByTimeAsync(250);
    await openPromise;

    const stepStartedAt = Date.now();
    const outputPromise = service.setOpenLoopOutput(0.24);
    await vi.advanceTimersByTimeAsync(250);
    await outputPromise;
    await vi.advanceTimersByTimeAsync(4_500);

    const result = detectStepSteadyState({
      samples,
      stepStartedAt
    });

    expect(result.steady).toBe(true);

    await service.closeConnection();
    await cleanupSettingsDir(settingsPath);
  });
});

const createTempSettingsPath = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "pid-helper-"));
  return join(directory, "settings.json");
};

const cleanupSettingsDir = async (settingsPath: string): Promise<void> => {
  await rm(join(settingsPath, ".."), {
    recursive: true,
    force: true
  });
};
