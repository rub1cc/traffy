import * as fs from "node:fs";
import * as path from "node:path";
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, nativeTheme, shell } from "electron";
import type { ActionResult, EngineState, SystemState } from "@shared/types";
import { CertificateAuthority } from "../engine/ca";
import { EngineHost } from "./engine-host";
import { buildMenu } from "./menu";
import { SystemProxy } from "./system/proxy";
import { certStatus, installTrust, removeTrust } from "./system/trust";

const isMac = process.platform === "darwin";
app.setName("Traffy");
// Development and tests point the app at a scratch folder instead of the real data.
if (process.env.TRAFFY_DATA_DIR) app.setPath("userData", process.env.TRAFFY_DATA_DIR);
const dataDir = app.getPath("userData");
const certPath = path.join(dataDir, "traffy-ca.pem");
const sysProxy = new SystemProxy(dataDir);

function resource(name: string): string {
  return app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked", "resources", name) : path.join(__dirname, "../../resources", name);
}

/** The stdio bridge agents launch (Electron's Node mode reads it from inside the asar). */
function bridgePath(): string {
  return path.join(__dirname, "mcp-bridge.js");
}

// ---------- command line ----------

async function runCli(cmd: string): Promise<number> {
  const out = (s: string) => process.stdout.write(s + "\n");
  const settings = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"));
    } catch {
      return {};
    }
  })();
  const port = Number(settings.port) || 9090;
  switch (cmd) {
    case "--status": {
      const status = fs.existsSync(certPath) ? await certStatus(certPath) : "notInstalled";
      out(`Certificate:  ${status === "trusted" ? "installed and trusted" : status === "untrusted" ? "installed but NOT trusted" : "not installed"}`);
      await sysProxy.detect();
      out(`System proxy: ${(await sysProxy.isActive(port)) ? `ON (127.0.0.1:${port})` : "off"}`);
      out(`Agent access: ${settings.mcpEnabled === false ? "off" : `on (127.0.0.1:${Number(settings.mcpPort) || 9091}/mcp)`}`);
      return 0;
    }
    case "--install-cert": {
      new CertificateAuthority(dataDir);
      const r = await installTrust(certPath);
      out(r.message);
      return r.ok ? 0 : 1;
    }
    case "--remove-cert": {
      const r = await removeTrust(certPath);
      out(r.message);
      return r.ok ? 0 : 1;
    }
    case "--proxy-off":
      await sysProxy.detect();
      sysProxy.disableSync();
      out("System proxy turned off.");
      return 0;
    case "--uninstall": {
      await sysProxy.detect();
      sysProxy.disableSync();
      out("System proxy turned off.");
      const r = await removeTrust(certPath);
      out(r.message);
      for (const f of ["traffy-ca.pem", "traffy-ca.key.pem", "rules.json", "settings.json", "agent-token", "proxy-backup.json"]) {
        fs.rmSync(path.join(dataDir, f), { force: true });
      }
      out("Deleted rules, settings and certificate files.");
      out("Traffy is uninstalled. You can now delete the app.");
      return r.ok ? 0 : 1;
    }
    default:
      out("Usage: Traffy [--status | --install-cert | --remove-cert | --proxy-off | --uninstall | --mcp]");
      return 0;
  }
}

const CLI_FLAGS = ["--status", "--install-cert", "--remove-cert", "--proxy-off", "--uninstall", "--help", "-h", "--mcp"];
const cliFlag = process.argv.slice(1).find((a) => CLI_FLAGS.includes(a));

if (cliFlag === "--mcp") {
  if (isMac) app.dock?.hide();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require(bridgePath());
} else if (cliFlag) {
  if (isMac) app.dock?.hide();
  void app.whenReady().then(async () => app.exit(await runCli(cliFlag)));
} else if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  startApp();
}

// ---------- the app ----------

function startApp(): void {
  let window: BrowserWindow | null = null;
  let quitting = false;
  let captureBusy = false;
  let appliedPort: number | null = null;
  let lastTrustCheck = 0;
  let shown = false;
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../../package.json"), "utf8")) as { version: string };
  process.env.TRAFFY_VERSION = app.isPackaged ? app.getVersion() : pkg.version;
  // Agents launch Traffy in the background when it isn't running.
  const background = process.argv.includes("--background");

  const system: SystemState = {
    platform: process.platform,
    captureOn: false,
    certStatus: "notInstalled",
    busy: null,
    proxySupported: sysProxy.supported,
    exePath: process.execPath,
    bridgeCommand: [process.execPath, bridgePath()],
    bridgeEnv: { ELECTRON_RUN_AS_NODE: "1", ...(process.env.TRAFFY_DATA_DIR ? { TRAFFY_DATA_DIR: dataDir } : {}) },
    dataDir,
    version: app.isPackaged ? app.getVersion() : pkg.version,
  };

  const engine = new EngineHost(dataDir, { setCapture: (on) => setCapture(on) });
  const pushSystem = (patch: Partial<SystemState>) => {
    Object.assign(system, patch);
    engine.sendSystem({ ...system });
  };

  async function refreshTrust(force = false): Promise<void> {
    if (!force && Date.now() - lastTrustCheck < 15_000) return;
    lastTrustCheck = Date.now();
    if (!fs.existsSync(certPath)) return;
    const status = await certStatus(certPath);
    if (status !== system.certStatus) pushSystem({ certStatus: status });
  }

  async function refreshCapture(): Promise<void> {
    const port = engine.state?.proxy.port;
    if (!port || captureBusy) return;
    const on = await sysProxy.isActive(port);
    if (on !== system.captureOn) pushSystem({ captureOn: on });
    if (on) appliedPort = port;
  }

  async function setCapture(on: boolean): Promise<ActionResult> {
    const state = engine.state;
    if (on && !state?.proxy.running) return { ok: false, message: state?.proxy.error ?? "Traffy's proxy isn't running." };
    if (captureBusy) return { ok: false, message: "Busy." };
    captureBusy = true;
    pushSystem({ busy: "capture" });
    const r = on ? await sysProxy.enable(state!.proxy.port) : await sysProxy.disable();
    captureBusy = false;
    appliedPort = on && r.ok ? state!.proxy.port : null;
    const active = state ? await sysProxy.isActive(state.proxy.port) : false;
    pushSystem({ busy: null, captureOn: active });
    if (r.ok) void engine.call("updateSettings", { captureWasOn: on }).catch(() => {});
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  }

  let pausedCount = 0;
  let startedCapture = false;
  engine.onState((s: EngineState) => {
    // The port changed while capturing: follow it.
    if (system.captureOn && appliedPort !== null && s.proxy.running && s.proxy.port !== appliedPort && !captureBusy) {
      void setCapture(true);
    }
    if (!startedCapture && s.proxy.running) {
      startedCapture = true;
      if (s.settings.captureOnLaunch && s.settings.captureWasOn && !system.captureOn) void setCapture(true);
    }
    // A breakpoint is waiting: get the user's attention if the window is in the background.
    if (s.paused.length > pausedCount && window && !window.isFocused()) {
      if (isMac) app.dock?.bounce("informational");
      else window.flashFrame(true);
    }
    pausedCount = s.paused.length;
  });
  engine.onCrash = () => {
    // Never leave the system pointing at a proxy that isn't there.
    if (system.captureOn) {
      sysProxy.disableSync();
      pushSystem({ captureOn: false });
    }
  };

  function createWindow(): void {
    window = new BrowserWindow({
      width: 1500,
      height: 880,
      minWidth: 1040,
      minHeight: 600,
      show: false,
      title: "Traffy",
      icon: resource("icon.png"),
      backgroundColor: "#0a0a0a",
      titleBarStyle: isMac ? "hiddenInset" : "default",
      trafficLightPosition: { x: 16, y: 18 },
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    window.once("ready-to-show", () => {
      if (background && !shown) window?.showInactive();
      else window?.show();
      shown = true;
    });
    window.on("closed", () => (window = null));
    window.on("focus", () => {
      window?.flashFrame(false);
      void refreshTrust();
      void refreshCapture();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (e, url) => {
      if (url !== window?.webContents.getURL()) e.preventDefault();
    });
    // Each page load gets a fresh channel to the engine.
    window.webContents.on("did-finish-load", () => window && engine.connect(window.webContents));
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL);
    else void window.loadFile(path.join(__dirname, "../renderer/index.html"));
  }

  app.on("second-instance", () => {
    if (!window) createWindow();
    else {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  });

  // ---------- IPC (OS integration only; traffic goes over the engine port) ----------

  ipcMain.handle("capture:set", (_e, on: boolean) => setCapture(on));
  ipcMain.handle("cert:install", async () => {
    pushSystem({ busy: "trust" });
    const r = await installTrust(certPath);
    await refreshTrust(true);
    pushSystem({ busy: null });
    return { ok: r.ok, message: r.message };
  });
  ipcMain.handle("cert:remove", async () => {
    pushSystem({ busy: "trust" });
    const r = await removeTrust(certPath);
    await refreshTrust(true);
    pushSystem({ busy: null });
    return { ok: r.ok, message: r.message };
  });
  ipcMain.handle("cert:regenerate", async () => {
    pushSystem({ busy: "trust" });
    await removeTrust(certPath);
    await engine.call("regenerateCA");
    await refreshTrust(true);
    pushSystem({ busy: null });
    return { ok: true, message: "A new certificate was created. Install it to keep decrypting HTTPS." };
  });
  ipcMain.handle("system:refresh", async () => {
    await refreshTrust(true);
    await refreshCapture();
  });
  ipcMain.handle("shell:reveal", (_e, p: string) => shell.showItemInFolder(p));
  ipcMain.handle("shell:open", (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url);
  });
  ipcMain.handle("dialog:file", async () => {
    const r = await dialog.showOpenDialog(window!, { properties: ["openFile"] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("dialog:save", async (_e, name: string, data: Uint8Array | string) => {
    const r = await dialog.showSaveDialog(window!, { defaultPath: path.join(app.getPath("downloads"), name) });
    if (r.canceled || !r.filePath) return false;
    fs.writeFileSync(r.filePath, typeof data === "string" ? data : Buffer.from(data));
    return true;
  });
  const icons = new Map<string, string | null>();
  ipcMain.handle("app:icon", async (_e, p: string) => {
    if (icons.has(p)) return icons.get(p);
    let url: string | null = null;
    try {
      if (fs.existsSync(p)) {
        // On macOS, getFileIcon returns a generic placeholder for apps whose icon lives in an asset
        // catalog (most current apps). Quick Look thumbnails give the real icon, as Finder shows it.
        let img = isMac ? await nativeImage.createThumbnailFromPath(p, { width: 64, height: 64 }).catch(() => null) : null;
        if (!img || img.isEmpty()) img = await app.getFileIcon(p, { size: isMac ? "normal" : "large" });
        url = img.resize({ width: 64, height: 64, quality: "best" }).toDataURL();
      }
    } catch {
      url = null;
    }
    icons.set(p, url);
    return url;
  });
  ipcMain.on("clipboard:write", (_e, text: string) => clipboard.writeText(String(text)));

  // ---------- lifecycle ----------

  void app.whenReady().then(async () => {
    nativeTheme.themeSource = "dark";
    if (isMac && !app.isPackaged) app.dock?.setIcon(resource("icon.png"));
    buildMenu(() => window);
    await sysProxy.detect();
    system.proxySupported = sysProxy.supported;
    system.proxyNote = sysProxy.note;
    engine.start();
    pushSystem({});
    createWindow();
    void refreshTrust(true);
    void refreshCapture();
    // Other apps (or the user) can change the proxy settings behind our back.
    setInterval(() => void refreshCapture(), 10_000).unref();
  });

  app.on("activate", () => {
    if (!window) createWindow();
  });
  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });

  const cleanup = () => {
    if (system.captureOn) sysProxy.disableSync();
    system.captureOn = false;
  };
  app.on("before-quit", (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    cleanup();
    void engine.stop().finally(() => app.quit());
  });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(sig, () => {
      cleanup();
      app.exit(0);
    });
  }
}
