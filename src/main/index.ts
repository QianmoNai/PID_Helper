import { app, BrowserWindow, ipcMain } from "electron";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createFileLogger } from "@main/app-logger";
import { SerialService } from "@main/serial-service";
import { SettingsRepository } from "@main/settings-repository";
import type {
  ApplicationMode,
  ControlMode,
  LogFileSnapshot,
  LogLevel,
  OptimizationPreferences,
  PidValues,
  PortConfig
} from "@shared/types";

let mainWindow: BrowserWindow | undefined;
let chartWindow: BrowserWindow | undefined;
let traceWindow: BrowserWindow | undefined;
let logWindow: BrowserWindow | undefined;

const logger = createFileLogger(join(app.getPath("userData"), "logs", "pid-helper.log"));
const settingsRepository = new SettingsRepository(
  join(app.getPath("userData"), "pid-helper.settings.json")
);
const serialService = new SerialService(settingsRepository, logger);

const serializeUnknown = (value: unknown): unknown =>
  value instanceof Error
    ? {
        name: value.name,
        message: value.message,
        stack: value.stack
      }
    : value;

const writeRendererLog = (
  level: LogLevel,
  source: string,
  message: string,
  context?: unknown
): void => {
  if (level === "debug") {
    logger.debug(source, message, context);
    return;
  }
  if (level === "info") {
    logger.info(source, message, context);
    return;
  }
  if (level === "warn") {
    logger.warn(source, message, context);
    return;
  }
  logger.error(source, message, context);
};

const loadRendererWindow = async (
  window: BrowserWindow,
  view: "main" | "chart" | "trace" | "logs" = "main"
): Promise<void> => {
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL);
    if (view !== "main") {
      url.searchParams.set("view", view);
    }
    await window.loadURL(url.toString());
    return;
  }

  await window.loadFile(join(__dirname, "../renderer/index.html"), {
    query: view === "main" ? {} : { view }
  });
};

const getLogSnapshot = (): LogFileSnapshot => {
  const status = logger.getLogStatus();
  if (!status) {
    return {
      filePath: "",
      content: "",
      byteLength: 0,
      lineCount: 0
    };
  }

  const content = readFileSync(status.filePath, "utf8");
  const fileStats = statSync(status.filePath);
  const normalized = content.replace(/\r\n/g, "\n");

  return {
    filePath: status.filePath,
    content,
    byteLength: Buffer.byteLength(content, "utf8"),
    lineCount: normalized.length === 0 ? 0 : normalized.split("\n").length,
    updatedAt: Number(fileStats.mtimeMs.toFixed(0))
  };
};

const sendToWindow = (
  window: BrowserWindow | undefined,
  channel: string,
  payload: unknown
): void => {
  if (!window || window.isDestroyed()) {
    return;
  }

  const { webContents } = window;
  if (webContents.isDestroyed()) {
    return;
  }

  webContents.send(channel, payload);
};

const forwardEventsToRenderer = (): void => {
  serialService.on("connection", (snapshot) => {
    sendToWindow(mainWindow, "serial:connection", snapshot);
    sendToWindow(chartWindow, "serial:connection", snapshot);
  });
  serialService.on("control", (snapshot) => {
    sendToWindow(mainWindow, "serial:control", snapshot);
  });
  serialService.on("sample", (sample) => {
    sendToWindow(mainWindow, "serial:sample", sample);
    sendToWindow(chartWindow, "serial:sample", sample);
  });
  serialService.on("parserStats", (stats) => {
    sendToWindow(mainWindow, "serial:parserStats", stats);
    sendToWindow(chartWindow, "serial:parserStats", stats);
  });
  serialService.on("trace", (entry) => {
    sendToWindow(traceWindow, "serial:trace", entry);
  });
};

const createChartWindow = async (): Promise<void> => {
  if (chartWindow && !chartWindow.isDestroyed()) {
    if (chartWindow.isMinimized()) {
      chartWindow.restore();
    }
    chartWindow.show();
    chartWindow.focus();
    logger.info("app.window", "复用已存在的窗口显示");
    return;
  }

  logger.info("app.window", "创建窗口显示");
  chartWindow = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 960,
    minHeight: 680,
    autoHideMenuBar: true,
    title: "窗口显示",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js")
    }
  });

  chartWindow.on("close", () => {
    logger.info("app.window", "窗口显示请求关闭");
    chartWindow = undefined;
  });

  await loadRendererWindow(chartWindow, "chart");

  chartWindow.on("closed", () => {
    logger.info("app.window", "窗口显示已关闭");
    chartWindow = undefined;
  });
};

const createWindow = async (): Promise<void> => {
  logger.info("app.window", "创建主窗口");
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 1080,
    minHeight: 760,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js")
    }
  });

  await loadRendererWindow(mainWindow, "main");

  mainWindow.on("closed", () => {
    logger.info("app.window", "主窗口已关闭");
    mainWindow = undefined;
  });
};

const createTraceWindow = async (): Promise<void> => {
  if (traceWindow && !traceWindow.isDestroyed()) {
    if (traceWindow.isMinimized()) {
      traceWindow.restore();
    }
    traceWindow.show();
    traceWindow.focus();
    logger.info("app.window", "复用已存在的数据流详情窗口");
    return;
  }

  logger.info("app.window", "创建数据流详情窗口");
  traceWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    autoHideMenuBar: true,
    title: "数据流详情",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js")
    }
  });

  traceWindow.on("close", () => {
    logger.info("app.window", "数据流详情窗口请求关闭");
    traceWindow = undefined;
  });

  await loadRendererWindow(traceWindow, "trace");

  traceWindow.on("closed", () => {
    logger.info("app.window", "数据流详情窗口已关闭");
    traceWindow = undefined;
  });
};

const createLogWindow = async (): Promise<void> => {
  if (logWindow && !logWindow.isDestroyed()) {
    if (logWindow.isMinimized()) {
      logWindow.restore();
    }
    logWindow.show();
    logWindow.focus();
    logger.info("app.window", "复用已存在的日志详情窗口");
    return;
  }

  logger.info("app.window", "创建日志详情窗口");
  logWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 920,
    minHeight: 640,
    autoHideMenuBar: true,
    title: "日志详情",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js")
    }
  });

  logWindow.on("close", () => {
    logger.info("app.window", "日志详情窗口请求关闭");
    logWindow = undefined;
  });

  await loadRendererWindow(logWindow, "logs");

  logWindow.on("closed", () => {
    logger.info("app.window", "日志详情窗口已关闭");
    logWindow = undefined;
  });
};

const registerIpcHandlers = (): void => {
  ipcMain.handle("settings:get", async () => serialService.getSettings());
  ipcMain.handle("settings:setApplicationMode", async (_event, mode: ApplicationMode) =>
    settingsRepository.saveApplicationMode(mode)
  );
  ipcMain.handle(
    "settings:setOptimizationPreferences",
    async (_event, preferences: OptimizationPreferences) =>
      settingsRepository.saveOptimizationPreferences(preferences)
  );
  ipcMain.handle("serial:listPorts", async () => serialService.listPorts());
  ipcMain.handle("serial:getSnapshot", async () => serialService.getConnectionSnapshot());
  ipcMain.handle("serial:getControlSnapshot", async () => serialService.getControlSnapshot());
  ipcMain.handle("serial:getTraceHistory", async () => serialService.getTraceHistory());
  ipcMain.handle("serial:open", async (_event, config: PortConfig, mode: ApplicationMode) =>
    serialService.openConnection(config, false, mode)
  );
  ipcMain.handle("serial:close", async () => serialService.closeConnection());
  ipcMain.handle("serial:reconnect", async (_event, mode: ApplicationMode) =>
    serialService.reconnect(mode)
  );
  ipcMain.handle("serial:writePid", async (_event, pid: PidValues) => serialService.writePid(pid));
  ipcMain.handle("serial:setApplicationMode", async (_event, mode: ApplicationMode) =>
    serialService.setApplicationMode(mode)
  );
  ipcMain.handle("serial:setControlMode", async (_event, mode: ControlMode) =>
    serialService.setControlMode(mode)
  );
  ipcMain.handle("serial:setOpenLoopOutput", async (_event, value: number) =>
    serialService.setOpenLoopOutput(value)
  );
  ipcMain.handle("serial:setSetpoint", async (_event, value: number) =>
    serialService.setSetpoint(value)
  );
  ipcMain.handle("chart:openWindow", async () => {
    await createChartWindow();
    return true;
  });
  ipcMain.handle("trace:openWindow", async () => {
    await createTraceWindow();
    return true;
  });
  ipcMain.handle("logs:openWindow", async () => {
    await createLogWindow();
    return true;
  });
  ipcMain.handle(
    "logs:write",
    async (
      _event,
      entry: { level: LogLevel; source: string; message: string; context?: unknown }
    ) => {
      writeRendererLog(entry.level, entry.source, entry.message, entry.context);
      return true;
    }
  );
  ipcMain.handle("logs:getStatus", async () => logger.getLogStatus());
  ipcMain.handle("logs:getSnapshot", async () => getLogSnapshot());
};

process.on("uncaughtException", (error) => {
  logger.error("process", "捕获到未处理异常", {
    error
  });
});

process.on("unhandledRejection", (reason) => {
  logger.error("process", "捕获到未处理 Promise 拒绝", {
    reason: serializeUnknown(reason)
  });
});

app.whenReady().then(async () => {
  logger.info("app.lifecycle", "应用准备完成", logger.getLogStatus());
  registerIpcHandlers();
  forwardEventsToRenderer();
  await createWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      logger.info("app.lifecycle", "应用被重新激活，准备创建窗口");
      await createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  logger.info("app.lifecycle", "所有窗口均已关闭");
  if (process.platform !== "darwin") {
    app.quit();
  }
});
