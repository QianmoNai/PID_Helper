import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProtocolFrame } from "@main/protocol-frame";
import { SerialService } from "@main/serial-service";
import { MOCK_PORT_PATH } from "@shared/constants";
import { SettingsRepository } from "@main/settings-repository";
import type { PortConfig } from "@shared/types";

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
    const samples: Array<{ target: number; actual: number; input: number; error: number }> = [];

    service.on("sample", (sample) => {
      samples.push({
        target: sample.target,
        actual: sample.actual,
        input: sample.input,
        error: sample.error
      });
    });

    const snapshot = await service.openConnection(mockConfig);
    await vi.advanceTimersByTimeAsync(260);

    expect(snapshot.state).toBe("connected");
    expect(samples.length).toBeGreaterThan(0);
    expect(samples[0]?.input).toBeTypeOf("number");
    expect(samples[0]?.error).toBeTypeOf("number");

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
