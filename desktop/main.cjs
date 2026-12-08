const { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, shell } = require("electron");
const path = require("path");
const pinokio = require("./pinokio.cjs");

let mainWindow = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "컷벤치",
    backgroundColor: "#12110e",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.loadFile(path.join(__dirname, "dist", "index.html"));
}

async function capturePrimaryPng() {
  const display = screen.getPrimaryDisplay();
  const width = Math.max(1, Math.round(display.size.width * display.scaleFactor));
  const height = Math.max(1, Math.round(display.size.height * display.scaleFactor));
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width, height },
  });
  const source =
    sources.find((item) => item.display_id === String(display.id)) ?? sources[0];
  if (!source) throw new Error("화면을 찾지 못했습니다.");
  return source.thumbnail.toPNG();
}

function deliverCapture(png) {
  const win = mainWindow ?? BrowserWindow.getAllWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.webContents.send("screen-captured", png);
}

ipcMain.handle("pinokio-ping", async (_event, url) => {
  const found = await pinokio.findStudio(String(url || ""));
  return { url: found };
});

ipcMain.handle("pinokio-enhance", async (_event, payload) => {
  const output = await pinokio.enhance({
    url: String(payload?.url || ""),
    bytes: payload?.bytes,
    scale: Number(payload?.scale) === 4 ? 4 : 2,
    creativity: Number(payload?.creativity),
    maxSide: Number(payload?.maxSide) || 0,
  });
  return output;
});

ipcMain.handle("capture-screen", async () => capturePrimaryPng());

app.whenReady().then(() => {
  createWindow();
  globalShortcut.register("Shift+F12", () => {
    capturePrimaryPng()
      .then((png) => deliverCapture(png))
      .catch((error) => {
        console.error(error);
      });
  });
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  app.quit();
});
