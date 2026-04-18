import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProtocolFrame } from "@main/protocol-frame";
import { SerialService } from "@main/serial-service";
import { MOCK_PORT_PATH } from "@shared/constants";
import { SettingsRepository } from "@main/settings-repository";
import { detectStepSteadyState } from "@shared/pid-identification";
import type { ParsedSample, PortConfig } from "@shared/types";

const mockConfig: PortConfig = {
  path: MOCK_PORT_PATH,
  baudRate: 115200,
  dataBits: 8,
  stopBits: 1,
  parity: "none"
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

    const snapshot = await service.openConnection(mockConfig);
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

  it("does not miss an ACK that arrives during the same write cycle", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath)) as SerialService & {
      activeSession: {
        config: PortConfig;
        close(): Promise<void>;
        write(data: Buffer): Promise<void>;
        isOpen(): boolean;
      };
      handleData(chunk: Buffer): void;
    };

    service.activeSession = {
      config: mockConfig,
      close: async () => undefined,
      write: async () => {
        service.handleData(buildProtocolFrame("ACK;PID"));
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

  it("updates the reported PID in mock feedback after an acknowledged write", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await service.openConnection(mockConfig);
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

    await service.openConnection(mockConfig);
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

  it("supports setting a closed-loop target value for optimization tests", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await service.openConnection(mockConfig);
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

  it("can overshoot the target in closed loop when the PID is more aggressive", async () => {
    const settingsPath = await createTempSettingsPath();
    const service = new SerialService(new SettingsRepository(settingsPath));
    const samples: ParsedSample[] = [];

    service.on("sample", (sample) => {
      samples.push(sample);
    });

    await service.openConnection(mockConfig);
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

    await service.openConnection(mockConfig);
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

    await service.openConnection(mockConfig);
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
