import type { FlowRow, FlowTag } from "@shared/types";

/** CSS colour (a token) for a method. */
export function methodColor(m: string): string {
  switch (m.toUpperCase()) {
    case "GET":
      return "var(--accent)";
    case "POST":
      return "var(--green)";
    case "PUT":
    case "PATCH":
      return "var(--amber)";
    case "DELETE":
      return "var(--red)";
    case "CONNECT":
      return "var(--muted)";
    default:
      return "var(--purple)";
  }
}

export function statusColor(f: FlowRow): string {
  switch (f.state) {
    case "failed":
      return "var(--red)";
    case "paused":
      return "var(--purple)";
    case "tunnel":
      return f.isWebSocket ? "var(--teal)" : "var(--faint)";
    case "pending":
    case "receiving":
      if (f.status === undefined) return "var(--faint)";
  }
  const s = f.status ?? 0;
  if (s >= 500) return "var(--red)";
  if (s >= 400) return "var(--amber)";
  if (s >= 300) return "var(--accent)";
  if (s >= 200) return "var(--green)";
  return "var(--muted)";
}

/** Short form for the list's Status column. */
export function statusShort(f: FlowRow): string {
  switch (f.state) {
    case "failed":
      return f.status !== undefined ? String(f.status) : "ERR";
    case "paused":
      return "PAUSE";
    case "tunnel":
      return f.isWebSocket ? "101" : "TLS";
    default:
      return f.status !== undefined ? String(f.status) : "…";
  }
}

/** Long form for the inspector's status badge. */
export function statusLabel(f: FlowRow & { statusText?: string }): string {
  switch (f.state) {
    case "failed":
      return f.status !== undefined ? `${f.status} · Failed` : "Failed";
    case "paused":
      return "Paused";
    case "tunnel":
      return f.isWebSocket ? "101 WebSocket" : "Encrypted tunnel";
    case "pending":
      if (f.status === undefined) return "Waiting";
  }
  if (f.status === undefined) return f.isTunnel ? "Encrypted tunnel" : "Waiting";
  return [String(f.status), f.statusText ?? ""].filter(Boolean).join(" ");
}

/** Icon for each tag; rows show only the icon (name in the tooltip), the inspector shows both. */
export const TAG_ICON: Record<FlowTag, string> = {
  "Map Local": "override",
  Rewritten: "rewrite",
  Breakpoint: "breakpoint",
  Aborted: "close",
  Blocked: "block",
  Replayed: "replay",
  Throttled: "network",
};

export const TAG_ORDER: FlowTag[] = ["Replayed", "Blocked", "Map Local", "Rewritten", "Breakpoint", "Aborted"];

export function tagColor(t: FlowTag): string {
  switch (t) {
    case "Map Local":
      return "var(--amber)";
    case "Rewritten":
      return "var(--teal)";
    case "Breakpoint":
      return "var(--purple)";
    case "Aborted":
    case "Blocked":
      return "var(--red)";
    case "Replayed":
      return "var(--accent)";
    case "Throttled":
      return "var(--muted)";
  }
}
