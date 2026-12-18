import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { MenuCommand } from "@shared/api";

const isMac = process.platform === "darwin";

export function buildMenu(getWindow: () => BrowserWindow | null): void {
  const send = (cmd: MenuCommand) => () => {
    const w = getWindow();
    if (!w) return;
    w.show();
    w.webContents.send("menu", cmd);
  };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { label: "Settings…", accelerator: "Cmd+,", click: send("settings") },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "Export as HAR…", accelerator: "CmdOrCtrl+Shift+E", click: send("export-har") },
        ...(isMac
          ? []
          : ([
              { type: "separator" },
              { label: "Settings…", accelerator: "Ctrl+,", click: send("settings") },
              { type: "separator" },
              { role: "quit" },
            ] as MenuItemConstructorOptions[])),
        ...(isMac ? ([{ type: "separator" }, { role: "close" }] as MenuItemConstructorOptions[]) : []),
      ],
    },
    { role: "editMenu" },
    {
      label: "Capture",
      submenu: [
        { label: "Toggle Capture", accelerator: "CmdOrCtrl+R", click: send("toggle-capture") },
        { type: "separator" },
        { label: "Clear Traffic", accelerator: "CmdOrCtrl+K", click: send("clear") },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Overview", accelerator: "CmdOrCtrl+0", click: send("overview") },
        { label: "All Traffic", accelerator: "CmdOrCtrl+1", click: send("traffic") },
        { type: "separator" },
        { label: "Search", accelerator: "CmdOrCtrl+F", click: send("find") },
        { label: "Filters", accelerator: "CmdOrCtrl+Shift+F", click: send("filters") },
        { type: "separator" },
        { label: "Inspector on the Right", accelerator: "CmdOrCtrl+Alt+]", click: send("inspector-right") },
        { label: "Inspector at the Bottom", accelerator: "CmdOrCtrl+Alt+[", click: send("inspector-bottom") },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : ([{ role: "toggleDevTools" }, { role: "forceReload" }] as MenuItemConstructorOptions[])),
      ],
    },
    {
      label: "Tools",
      submenu: [
        { label: "Rules and Tools", accelerator: "CmdOrCtrl+Alt+T", click: send("tools") },
        { label: "Breakpoints", accelerator: "CmdOrCtrl+Alt+B", click: send("breakpoints") },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [{ label: "Proxy Setup for Command-Line Tools", click: send("settings") }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
