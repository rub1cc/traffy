import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { BreakpointDecision, EngineState, HeaderField, PausedInfo } from "@shared/types";
import { bytes } from "@shared/format";
import { engine } from "../lib/engine";
import { methodColor } from "../lib/flowfmt";
import { cmdKey, cx, mod, utf8 } from "../lib/util";
import { prettyJson } from "./BodyView";
import { CodeArea } from "./CodeEditor";
import { Button, Icon } from "./ui";

const headersText = (h: HeaderField[]) => h.map((x) => `${x.name}: ${x.value}`).join("\n");
function parseHeaders(text: string): HeaderField[] {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const i = line.indexOf(":");
      return i < 0 ? null : { name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() };
    })
    .filter((h): h is HeaderField => !!h && !!h.name);
}

function Editor({ hit }: { hit: PausedInfo }) {
  const isRequest = hit.phase === "Request";
  const original = isRequest ? hit.request.body : (hit.response?.body ?? new Uint8Array());
  const text = useMemo(() => utf8(original), [original]);
  // JSON is shown pretty-printed; left unchanged, the original bytes are sent.
  const initial = useMemo(() => (text !== null && original.length < 2_000_000 ? (prettyJson(text) ?? text) : (text ?? "")), [text, original.length]);
  const [method, setMethod] = useState(hit.request.method);
  const [url, setUrl] = useState(hit.request.url);
  const [status, setStatus] = useState(String(hit.response?.status ?? ""));
  const [headers, setHeaders] = useState(headersText(isRequest ? hit.request.headers : (hit.response?.headers ?? [])));
  const [body, setBody] = useState(initial);

  const decide = (d: BreakpointDecision) => engine.send("resolvePaused", hit.pauseId, d);
  const execute = () => {
    const newBody = text === null || body === initial ? original : new TextEncoder().encode(body);
    const hs = parseHeaders(headers);
    if (isRequest) decide({ kind: "request", request: { method: method.trim().toUpperCase() || hit.request.method, url: url.trim(), headers: hs, body: newBody } });
    else {
      const code = Number(status);
      decide({ kind: "response", response: { status: Number.isInteger(code) && code >= 100 && code <= 999 ? code : hit.response!.status, headers: hs, body: newBody } });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && cmdKey(e)) {
        e.preventDefault();
        execute();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="bp-editor">
      <div className="bp-head">
        <Icon name="pause" size={18} />
        <div>
          <div className="strong">Paused at {hit.phase.toLowerCase()}</div>
          <div className="hint">{isRequest ? "Edit the request, then send it to the server." : "Edit the server's response, then send it to the app."}</div>
        </div>
      </div>
      <div className="bp-body">
        <label className="field">
          <span className="field-label">Request</span>
          {isRequest ? (
            <div className="input-group">
              <input className="mono bp-method" value={method} onChange={(e) => setMethod(e.target.value)} spellCheck={false} />
              <input className="mono" value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} />
            </div>
          ) : (
            <div className="bp-url">
              <span className="method-text" style={{ color: methodColor(hit.request.method) }}>{hit.request.method}</span>
              <span className="mono">{hit.request.url}</span>
            </div>
          )}
        </label>
        {!isRequest && (
          <label className="field bp-status">
            <span className="field-label">Status code</span>
            <input className="mono" value={status} onChange={(e) => setStatus(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span className="field-label">Headers</span>
          <textarea className="mono bp-headers" value={headers} onChange={(e) => setHeaders(e.target.value)} spellCheck={false} />
        </label>
        <div className="field bp-body-field">
          <span className="field-label">Body</span>
          {text !== null ? (
            <CodeArea value={body} onChange={setBody} title="Body" expandable={false} fill />
          ) : (
            <div className="hint">Binary body ({bytes(original.length)}) will be sent unchanged.</div>
          )}
        </div>
      </div>
      <div className="modal-foot">
        <Button variant="danger" onClick={() => decide({ kind: "abort" })}>Abort</Button>
        <Button variant="primary" onClick={execute}>Execute <span className="kbd-hint">{mod}↩</span></Button>
      </div>
    </div>
  );
}

export function BreakpointModal({ state }: { state: EngineState }) {
  const hits = state.paused;
  const [selected, setSelected] = useState<string | null>(null);
  const current = hits.find((h) => h.pauseId === selected) ?? hits[0];
  return createPortal(
    <div className="modal-backdrop">
      <div className="modal bp-modal" role="dialog" aria-modal="true" aria-label="Paused requests">
        {hits.length > 1 && (
          <div className="bp-list">
            <div className="bp-list-title">{hits.length} paused</div>
            {hits.map((h) => (
              <button key={h.pauseId} className={cx("bp-item", h.pauseId === current.pauseId && "active")} onClick={() => setSelected(h.pauseId)}>
                <span className="bp-item-top">
                  <span className={cx("bp-phase", h.phase === "Request" ? "req" : "res")}>{h.phase}</span>
                  <span className="method-text" style={{ color: methodColor(h.request.method) }}>{h.request.method}</span>
                </span>
                <span className="bp-item-url">{h.request.url}</span>
              </button>
            ))}
          </div>
        )}
        <Editor key={current.pauseId} hit={current} />
      </div>
    </div>,
    document.body
  );
}
