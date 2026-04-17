import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { SerialService } from "@main/serial-service";
import { SettingsRepository } from "@main/settings-repository";
import type { ControlMode, PidValues, PortConfig } from "@shared/types";

let mainWindow: BrowserWindow | undefined;
let traceWindow: BrowserWindow | undefined;

const settingsRepository = new SettingsRepository(
  join(app.getPath("userData"), "pid-helper.settings.json")
);
const serialService = new SerialService(settingsRepository);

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
    return;
  }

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
    traceWindow = undefined;
  });

  await loadRendererWindow(traceWindow, "trace");

  traceWindow.on("closed", () => {
    traceWindow = undefined;
  });
};

const registerIpcHandlers = (): void => {
  ipcMain.handle("settings:get", async () => serialService.getSettings());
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
  ipcMain.handle("trace:openWindow", async () => {
    await createTraceWindow();
    return true;
  });
};

app.whenReady().then(async () => {
  registerIpcHandlers();
  forwardEventsToRenderer();
  await createWindow();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
