import type { AppIdentity, ContentCategory, FlowRow, FlowState, FlowTag, HeaderField } from "@shared/types";
import { header } from "./headers";

export const CAPTURE_LIMIT = 20 * 1024 * 1024;

/** Tags meaning Traffy changed the traffic. */
export const MODIFYING_TAGS = new Set<FlowTag>(["Map Local", "Rewritten", "Breakpoint", "Aborted", "Blocked"]);

export function categoryOf(contentType: string | undefined): ContentCategory {
  if (!contentType) return "—";
  const ct = contentType.toLowerCase();
  if (ct.includes("json")) return "JSON";
  if (ct.includes("html")) return "HTML";
  if (ct.includes("javascript") || ct.includes("ecmascript")) return "JS";
  if (ct.includes("css")) return "CSS";
  if (ct.startsWith("image/")) return "Image";
  if (ct.includes("font")) return "Font";
  if (ct.startsWith("video/") || ct.startsWith("audio/") || ct.includes("mpegurl")) return "Media";
  if (ct.includes("xml")) return "XML";
  if (ct.includes("form-urlencoded") || ct.includes("multipart")) return "Form";
  if (ct.startsWith("text/")) return "Text";
  return "Binary";
}

/** Accumulates a body up to the capture limit without copying on every chunk. */
export class BodyBuffer {
  private chunks: Buffer[] = [];
  private joined: Buffer | null = Buffer.alloc(0);
  kept = 0;
  truncated = false;

  append(chunk: Buffer): void {
    if (this.kept >= CAPTURE_LIMIT) {
      this.truncated = true;
      return;
    }
    const room = CAPTURE_LIMIT - this.kept;
    const piece = chunk.length > room ? chunk.subarray(0, room) : chunk;
    if (chunk.length > room) this.truncated = true;
    this.chunks.push(piece);
    this.kept += piece.length;
    this.joined = null;
  }

  set(data: Buffer): void {
    this.chunks = [];
    this.kept = 0;
    this.truncated = false;
    this.joined = null;
    this.append(data);
  }

  get bytes(): Buffer {
    if (!this.joined) {
      this.joined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
      this.chunks = this.joined.length ? [this.joined] : [];
    }
    return this.joined;
  }
}

let nextFlowId = 1;
export const peekNextFlowId = () => nextFlowId;

/** Engine-side mutable record of one request/response (or tunnel). */
export class Flow {
  readonly id = nextFlowId++;
  startedAt = Date.now();
  endedAt?: number;
  isTunnel = false;
  isWebSocket = false;
  note?: string;
  requestHeaders: HeaderField[] = [];
  readonly requestBody = new BodyBuffer();
  requestBodySize = 0;
  status?: number;
  statusText?: string;
  responseHeaders: HeaderField[] = [];
  readonly responseBody = new BodyBuffer();
  responseBodySize = 0;
  bytesSent = 0;
  bytesReceived = 0;
  state: FlowState = "pending";
  error?: string;
  readonly tags = new Set<FlowTag>();
  readonly ruleIds: Partial<Record<FlowTag, string>> = {};
  replayOf?: number;
  app?: AppIdentity;
  /** Block & Hide: refused and never listed. */
  suppressed = false;
  /** Bumped on every change, for caches keyed by content. */
  revision = 0;

  constructor(
    readonly connectionId: number,
    public scheme: string,
    public host: string,
    public port: number,
    public method: string,
    public path: string
  ) {}

  get authority(): string {
    const defaultPort = this.scheme === "https" ? 443 : 80;
    const h = this.host.includes(":") ? `[${this.host}]` : this.host;
    return this.port === defaultPort ? h : `${h}:${this.port}`;
  }

  get url(): string {
    return this.isTunnel ? `${this.scheme}://${this.authority}` : `${this.scheme}://${this.authority}${this.path}`;
  }

  get pathOnly(): string {
    if (this.isTunnel) return "";
    const q = this.path.indexOf("?");
    return q < 0 ? this.path : this.path.slice(0, q);
  }

  get query(): string {
    const q = this.path.indexOf("?");
    return q < 0 || this.isTunnel ? "" : this.path.slice(q + 1);
  }

  get duration(): number | undefined {
    return this.endedAt === undefined ? undefined : this.endedAt - this.startedAt;
  }

  get responseContentType() {
    return header(this.responseHeaders, "content-type");
  }

  get requestContentType() {
    return header(this.requestHeaders, "content-type");
  }

  get category(): ContentCategory {
    if (this.isWebSocket) return "WebSocket";
    if (this.isTunnel) return "Tunnel";
    return categoryOf(this.responseContentType);
  }

  get isError(): boolean {
    return this.state === "failed" || (this.status ?? 0) >= 400;
  }

  get isFinished(): boolean {
    return this.state === "completed" || this.state === "failed" || this.state === "tunnel";
  }

  get displaySize(): number {
    return this.isTunnel || this.isWebSocket ? this.bytesReceived : this.responseBodySize;
  }

  get method_(): string {
    return this.isTunnel ? "CONNECT" : this.method;
  }

  get isModified(): boolean {
    for (const t of this.tags) if (MODIFYING_TAGS.has(t)) return true;
    return false;
  }

  complete(): void {
    if (this.state === "failed") return;
    this.state = "completed";
    this.endedAt = Date.now();
  }

  fail(message: string): void {
    this.state = "failed";
    this.error = message;
    this.endedAt = Date.now();
  }

  toRow(): FlowRow {
    return {
      id: this.id,
      connectionId: this.connectionId,
      startedAt: this.startedAt,
      duration: this.duration,
      scheme: this.scheme,
      host: this.host,
      port: this.port,
      method: this.method_,
      path: this.isTunnel ? "" : this.path,
      isTunnel: this.isTunnel,
      isWebSocket: this.isWebSocket,
      status: this.status,
      state: this.state,
      error: this.error,
      tags: [...this.tags],
      ruleIds: { ...this.ruleIds },
      category: this.category,
      size: this.displaySize,
      requestSize: this.requestBodySize,
      app: this.app,
      replayOf: this.replayOf,
    };
  }
}

export function parseAuthority(s: string, defaultPort: number): { host: string; port: number } | null {
  if (s.startsWith("[")) {
    const close = s.indexOf("]");
    if (close < 0) return null;
    const host = s.slice(1, close);
    const rest = s.slice(close + 1);
    if (!rest) return { host, port: defaultPort };
    const p = Number(rest.slice(1));
    return rest.startsWith(":") && Number.isInteger(p) ? { host, port: p } : null;
  }
  const parts = s.split(":");
  if (parts.length === 2 && parts[0] && /^\d+$/.test(parts[1])) return { host: parts[0], port: Number(parts[1]) };
  if (parts.length === 1 && s) return { host: s, port: defaultPort };
  return null;
}
