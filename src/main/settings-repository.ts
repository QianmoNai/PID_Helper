import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  ApplicationMode,
  OptimizationPreferences,
  PidValues,
  PortConfig,
  StoredSettings
} from "@shared/types";

export class SettingsRepository {
  constructor(private readonly settingsPath: string) {}

  async load(): Promise<StoredSettings> {
    try {
      const content = await readFile(this.settingsPath, "utf8");
      return JSON.parse(content) as StoredSettings;
    } catch {
      return {};
    }
  }

  async saveRecentConnection(config: PortConfig): Promise<StoredSettings> {
    return this.update({ recentConnection: config });
  }

  async saveLastAppliedPid(pid: PidValues): Promise<StoredSettings> {
    return this.update({ lastAppliedPid: pid });
  }

  async saveApplicationMode(mode: ApplicationMode): Promise<StoredSettings> {
    return this.update({ applicationMode: mode });
  }

  async saveOptimizationPreferences(
    optimizationPreferences: OptimizationPreferences
  ): Promise<StoredSettings> {
    return this.update({ optimizationPreferences });
  }

  async update(partial: Partial<StoredSettings>): Promise<StoredSettings> {
    const next = {
      ...(await this.load()),
      ...partial
    };
    await mkdir(dirname(this.settingsPath), { recursive: true });
    await writeFile(this.settingsPath, JSON.stringify(next, null, 2), "utf8");
    return next;
  }
}
