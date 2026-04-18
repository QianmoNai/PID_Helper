import { app, BrowserWindow, ipcMain, shell } from "electron";
import { join } from "node:path";
import { createFileLogger } from "@main/app-logger";
import { SerialService } from "@main/serial-service";
import { SettingsRepository } from "@main/settings-repository";
import type {
  ApplicationMode,
  ControlMode,
  LogLevel,
  PidValues,
  PortConfig
} from "@shared/types";

let mainWindow: BrowserWindow | undefined;
let traceWindow: BrowserWindow | undefined;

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
  view: "main" | "trace" = "main"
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
  });
  serialService.on("control", (snapshot) => {
    sendToWindow(mainWindow, "serial:control", snapshot);
  });
  serialService.on("sample", (sample) => {
    sendToWindow(mainWindow, "serial:sample", sample);
  });
  serialService.on("parserStats", (stats) => {
    sendToWindow(mainWindow, "serial:parserStats", stats);
  });
  serialService.on("trace", (entry) => {
    sendToWindow(traceWindow, "serial:trace", entry);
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

const registerIpcHandlers = (): void => {
  ipcMain.handle("settings:get", async () => serialService.getSettings());
  ipcMain.handle("settings:setApplicationMode", async (_event, mode: ApplicationMode) =>
    settingsRepository.saveApplicationMode(mode)
  );
  ipcMain.handle("serial:listPorts", async () => serialService.listPorts());
  ipcMain.handle("serial:getSnapshot", async () => serialService.getConnectionSnapshot());
  ipcMain.handle("serial:getControlSnapshot", async () => serialService.getControlSnapshot());
  ipcMain.handle("serial:getTraceHistory", async () => serialService.getTraceHistory());
  ipcMain.handle("serial:open", async (_event, config: PortConfig) =>
    serialService.openConnection(config)
  );
  ipcMain.handle("serial:close", async () => serialService.closeConnection());
  ipcMain.handle("serial:reconnect", async () => serialService.reconnect());
  ipcMain.handle("serial:writePid", async (_event, pid: PidValues) => serialService.writePid(pid));
  ipcMain.handle("serial:setControlMode", async (_event, mode: ControlMode) =>
    serialService.setControlMode(mode)
  );
  ipcMain.handle("serial:setOpenLoopOutput", async (_event, value: number) =>
    serialService.setOpenLoopOutput(value)
  );
  ipcMain.handle("serial:setSetpoint", async (_event, value: number) =>
    serialService.setSetpoint(value)
  );
  ipcMain.handle("trace:openWindow", async () => {
    await createTraceWindow();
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
  ipcMain.handle("logs:openDirectory", async () => {
    const status = logger.getLogStatus();
    if (!status) {
      return false;
    }

    const result = await shell.openPath(status.directoryPath);
    if (result) {
      logger.error("app.logs", "打开日志目录失败", {
        directoryPath: status.directoryPath,
        result
      });
      return false;
    }

    logger.info("app.logs", "已打开日志目录", status);
    return true;
  });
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
