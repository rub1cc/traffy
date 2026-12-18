// Page and tab names shared by the shell (App.tsx), the Tools page and the Settings page.
import type { EngineState } from "@shared/types";

export type ToolsTab = "mapLocal" | "rewrite" | "breakpoints" | "blockList" | "allowList" | "network" | "ssl";
export type SettingsTab = "general" | "certificate" | "agents";

export type Page =
  | { kind: "overview" }
  | { kind: "traffic" }
  | { kind: "tools"; tab: ToolsTab; /** Rule to select and show in the editor. */ focus?: string }
  | { kind: "settings"; tab: SettingsTab };

export interface ToolsPageProps {
  state: EngineState;
  tab: ToolsTab;
  /** Rule id to select when the page opens (e.g. after "Add Breakpoint…" on a request). */
  focus?: string;
  onNavigate: (page: Page) => void;
}

export interface SettingsPageProps {
  state: EngineState;
  tab: SettingsTab;
  onNavigate: (page: Page) => void;
}

export const TOOLS_TABS: { tab: ToolsTab; label: string; icon: string }[] = [
  { tab: "mapLocal", label: "Map Local", icon: "override" },
  { tab: "rewrite", label: "Rewrite", icon: "rewrite" },
  { tab: "breakpoints", label: "Breakpoints", icon: "breakpoint" },
  { tab: "blockList", label: "Block List", icon: "block" },
  { tab: "allowList", label: "Allow List", icon: "allow" },
  { tab: "network", label: "Network", icon: "network" },
  { tab: "ssl", label: "SSL Proxying", icon: "lock" },
];

export const SETTINGS_TABS: { tab: SettingsTab; label: string; icon: string }[] = [
  { tab: "general", label: "General", icon: "gear" },
  { tab: "certificate", label: "Certificate", icon: "shield" },
  { tab: "agents", label: "Agents", icon: "robot" },
];
