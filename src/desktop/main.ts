import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, Menu, nativeTheme, shell } from "electron";
import type { RunningServer } from "../server/server.ts";

/** Apps opened from the desktop miss the PATH set in the user's shell, so commands would not be found. */
function loadShellPath() {
  if (process.platform === "win32") return;
  try {
    const mark = "__MOTH_PATH__";
    const output = execFileSync(process.env.SHELL ?? "/bin/sh", ["-ilc", `printf '${mark}%s${mark}' "$PATH"`], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    process.env.PATH = output.split(mark)[1] || process.env.PATH;
  } catch {
    // Keep the PATH the app started with.
  }
}

let server: RunningServer | undefined;

async function openWindow() {
  const window = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 420,
    minHeight: 480,
    show: false,
    title: "Moth",
    icon: join(__dirname, "web", "icon.png"),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#161616" : "#f7f7f7",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const { origin } = new URL(server!.url);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_, permission, allow) => allow(permission === "clipboard-sanitized-write"));
  window.once("ready-to-show", () => window.show());
  await window.loadURL(server!.url);
}

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());
  app.on("activate", () => server && !BrowserWindow.getAllWindows().length && void openWindow());
  app.on("before-quit", () => server?.close());
  void app.whenReady().then(async () => {
    loadShellPath();
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);
    const { startServer } = (await import(pathToFileURL(join(__dirname, "server.js")).href)) as typeof import("../server/server.ts");
    server = await startServer();
    await openWindow();
  });
} else {
  app.quit();
}
