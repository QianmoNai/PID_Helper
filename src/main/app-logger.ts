import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { LogLevel, LogStatus } from "@shared/types";

export interface AppLogger {
  debug(source: string, message: string, context?: unknown): void;
  info(source: string, message: string, context?: unknown): void;
  warn(source: string, message: string, context?: unknown): void;
  error(source: string, message: string, context?: unknown): void;
  getLogStatus(): LogStatus | undefined;
}

const serializeContext = (context: unknown): string => {
  if (context === undefined) {
    return "";
  }

  const seen = new WeakSet<object>();
  return JSON.stringify(context, (_key, value: unknown) => {
    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
        stack: value.stack
      };
    }

    if (Buffer.isBuffer(value)) {
      return {
        type: "Buffer",
        byteLength: value.length,
        hex: value.toString("hex").toUpperCase()
      };
    }

    if (typeof value === "bigint") {
      return value.toString();
    }

    if (typeof value === "object" && value !== null) {
      if (seen.has(value)) {
        return "[Circular]";
      }
      seen.add(value);
    }

    return value;
  });
};

class FileAppLogger implements AppLogger {
  constructor(private readonly logFilePath: string) {
    mkdirSync(dirname(logFilePath), {
      recursive: true
    });
  }

  debug(source: string, message: string, context?: unknown): void {
    this.write("debug", source, message, context);
  }

  info(source: string, message: string, context?: unknown): void {
    this.write("info", source, message, context);
  }

  warn(source: string, message: string, context?: unknown): void {
    this.write("warn", source, message, context);
  }

  error(source: string, message: string, context?: unknown): void {
    this.write("error", source, message, context);
  }

  getLogStatus(): LogStatus {
    return {
      filePath: this.logFilePath,
      directoryPath: dirname(this.logFilePath)
    };
  }

  private write(level: LogLevel, source: string, message: string, context?: unknown): void {
    const timestamp = new Date().toISOString();
    const serializedContext = serializeContext(context);
    const line = `${timestamp} [${level.toUpperCase()}] ${source} ${message}${
      serializedContext ? ` ${serializedContext}` : ""
    }\n`;

    try {
      appendFileSync(this.logFilePath, line, "utf8");
    } catch (error) {
      console.error("日志写入失败", error);
    }

    const consoleMethod =
      level === "debug"
        ? console.debug
        : level === "info"
          ? console.info
          : level === "warn"
            ? console.warn
            : console.error;

    if (serializedContext) {
      consoleMethod(`[${source}] ${message}`, context);
      return;
    }

    consoleMethod(`[${source}] ${message}`);
  }
}

export const createFileLogger = (logFilePath: string): AppLogger =>
  new FileAppLogger(logFilePath);

export const createNoopLogger = (): AppLogger => ({
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  getLogStatus: () => undefined
});
