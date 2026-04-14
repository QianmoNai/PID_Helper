import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { SerialService } from "@main/serial-service";
import { SettingsRepository } from "@main/settings-repository";
import type { PidValues, PortConfig } from "@shared/types";

let mainWindow: BrowserWindow | undefined;

const settingsRepository = new SettingsRepository(
  join(app.getPath("userData"), "pid-helper.settings.json")
);
const serialService = new SerialService(settingsRepository);

const forwardEventsToRenderer = (): void => {
  serialService.on("connection", (snapshot) => {
    mainWindow?.webContents.send("serial:connection", snapshot);
  });
  serialService.on("sample", (sample) => {
    mainWindow?.webContents.send("serial:sample", sample);
  });
  serialService.on("parserStats", (stats) => {
    mainWindow?.webContents.send("serial:parserStats", stats);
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

  if (process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
};

const registerIpcHandlers = (): void => {
  ipcMain.handle("settings:get", async () => serialService.getSettings());
  ipcMain.handle("serial:listPorts", async () => serialService.listPorts());
  ipcMain.handle("serial:getSnapshot", async () => serialService.getConnectionSnapshot());
  ipcMain.handle("serial:open", async (_event, config: PortConfig) =>
    serialService.openConnection(config)
  );
  ipcMain.handle("serial:close", async () => serialService.closeConnection());
  ipcMain.handle("serial:reconnect", async () => serialService.reconnect());
  ipcMain.handle("serial:writePid", async (_event, pid: PidValues) => serialService.writePid(pid));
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
