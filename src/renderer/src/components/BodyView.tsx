import { useEffect, useMemo, useState } from "react";
import type { BodyPayload, HeaderField } from "@shared/types";
import { bytes } from "@shared/format";
import { bridge, engine } from "../lib/engine";
import { cx, utf8 } from "../lib/util";
import { highlightHtmlLines, looksLikeMarkup, prettyHtml } from "../lib/markup";
import { HtmlPreview } from "./HtmlPreview";
import { Button, Segmented, notify } from "./ui";

const HIGHLIGHT_LIMIT = 600_000;
const HEX_LIMIT = 64 * 1024;
/** Markup bigger than this is shown as it came: formatting it would stall the window. */
const MARKUP_LIMIT = 2_000_000;

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** JSON with keys, strings, numbers and literals coloured. Input is escaped first. */
export function highlightJson(text: string): string {
  return escapeHtml(text).replace(
    /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g,
    (m, str: string | undefined, colon: string | undefined, num: string | undefined, lit: string | undefined) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
      if (num) return `<span class="j-num">${num}</span>`;
      if (lit) return `<span class="j-lit">${lit}</span>`;
      return m;
    }
  );
}

export function prettyJson(text: string): string | null {
  const t = text.trim();
  if (!t || !"{[".includes(t[0])) return null;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return null;
  }
}

function formItems(text: string): { name: string; value: string }[] {
  return text
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf("=");
      const dec = (s: string) => {
        try {
          return decodeURIComponent(s.replace(/\+/g, " "));
        } catch {
          return s;
        }
      };
      return i < 0 ? { name: dec(pair), value: "" } : { name: dec(pair.slice(0, i)), value: dec(pair.slice(i + 1)) };
    });
}

function hexDump(data: Uint8Array): string {
  const lines: string[] = [];
  const n = Math.min(data.length, HEX_LIMIT);
  for (let off = 0; off < n; off += 16) {
    const row = data.subarray(off, Math.min(off + 16, n));
    let hex = "";
    let ascii = "";
    for (let i = 0; i < 16; i++) {
      if (i < row.length) {
        hex += row[i].toString(16).padStart(2, "0") + (i === 7 ? "  " : " ");
        ascii += row[i] >= 0x20 && row[i] < 0x7f ? String.fromCharCode(row[i]) : ".";
      } else hex += i === 7 ? "    " : "   ";
    }
    lines.push(`${off.toString(16).padStart(8, "0")}  ${hex} ${ascii}`);
  }
  return lines.join("\n");
}

export function KeyValues({ rows, empty }: { rows: { name: string; value: string }[]; empty: string }) {
  if (!rows.length) return <div className="pane-empty">{empty}</div>;
  return (
    <div className="kv">
      {rows.map((r, i) => (
        <div key={i} className="kv-row">
          <div className="kv-name">{r.name}</div>
          <div className="kv-value">{r.value}</div>
        </div>
      ))}
    </div>
  );
}

type Kind = "empty" | "image" | "json" | "markup" | "form" | "text" | "binary";

const isMarkupType = (ct: string) => /html|xml|svg/.test(ct);

export function BodyView({
  body,
  flowId,
  which,
  headers,
  url,
}: {
  body: BodyPayload;
  flowId: number;
  which: "request" | "response";
  headers: HeaderField[];
  /** The request URL: relative links in an HTML preview resolve against it. */
  url: string;
}) {
  const ct = (body.contentType ?? "").toLowerCase();
  const text = useMemo(() => (ct.startsWith("image/") && !ct.includes("svg") ? null : utf8(body.bytes)), [body.bytes, ct]);
  const pretty = useMemo(() => (text !== null && text.length < 20_000_000 ? prettyJson(text) : null), [text]);
  const kind: Kind =
    body.bytes.length === 0
      ? "empty"
      : ct.startsWith("image/") && !ct.includes("svg")
        ? "image"
        : pretty !== null
          ? "json"
          : text !== null && (isMarkupType(ct) || looksLikeMarkup(text))
            ? "markup"
          : text !== null && ct.includes("x-www-form-urlencoded")
            ? "form"
            : text !== null
              ? "text"
              : "binary";
  // A web page (not XML) can also be shown rendered. That's the costliest view, so it's built only when asked for.
  const previewable = kind === "markup" && (ct.includes("html") || (!ct && /^\s*<(!doctype html|html)/i.test(text!.slice(0, 200))));
  const [mode, setMode] = useState<"preview" | "pretty" | "raw">("pretty");
  // Once built, the preview stays mounted (hidden) so switching views doesn't rebuild it. It goes with the selection.
  const [previewed, setPreviewed] = useState(false);
  useEffect(() => {
    if (mode === "preview") setPreviewed(true);
  }, [mode]);
  // Formatted once, the first time Pretty is shown, then kept while this request is selected.
  const [formatted, setFormatted] = useState(false);
  if (!formatted && kind === "markup" && mode === "pretty") setFormatted(true);
  const tooBig = kind === "markup" && text!.length > MARKUP_LIMIT;
  const markup = useMemo(() => (formatted && !tooBig ? prettyHtml(text!) : null), [formatted, tooBig, text]);
  const markupHtml = useMemo(() => (markup !== null && markup.length <= HIGHLIGHT_LIMIT ? highlightHtmlLines(markup) : null), [markup]);

  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<string | null>(null);
  useEffect(() => {
    if (kind !== "image") return setImgUrl(null);
    const url = URL.createObjectURL(new Blob([body.bytes as BlobPart], { type: ct.split(";")[0] }));
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [body.bytes, ct, kind]);

  const copy = () => {
    const s = kind === "json" && mode === "pretty" ? pretty! : kind === "markup" && mode === "pretty" ? (markup ?? text) : text;
    if (s === null) return notify("Binary bodies can't be copied as text. Use Save instead.", "warning");
    bridge.copy(s);
    notify("Copied.");
  };
  const save = async () => {
    const full = await engine.call("body", flowId, which);
    if (full) await bridge.saveFile(full.name, full.bytes);
  };

  const highlighted = useMemo(
    () => (kind === "json" && mode === "pretty" && pretty!.length <= HIGHLIGHT_LIMIT ? highlightJson(pretty!) : null),
    [kind, mode, pretty]
  );

  if (kind === "empty") {
    const declared = headers.find((h) => h.name.toLowerCase() === "content-length")?.value;
    return <div className="pane-empty">{body.size > 0 ? "The body wasn't captured." : declared && declared !== "0" ? "No body captured." : "No body"}</div>;
  }


  return (
    <div className="body-view">
      <div className="body-bar">
        {(kind === "json" || kind === "form" || kind === "markup") && (
          <Segmented
            size="sm"
            value={mode}
            onChange={setMode}
            options={[
              { value: "raw" as const, label: "Raw" },
              { value: "pretty" as const, label: kind === "form" ? "Fields" : "Pretty" },
              ...(previewable ? [{ value: "preview" as const, label: "Preview" }] : []),
            ]}
          />
        )}
        <span className="body-meta">
          {kind === "image" && imgSize ? `${imgSize} · ` : ""}
          {bytes(body.decodedSize, "0 B")}
          {body.encoding && body.decodedSize !== body.size ? ` (${bytes(body.size, "0 B")} ${body.encoding})` : ""}
          {kind === "binary" ? " · binary" : ""}
        </span>
        {body.captureTruncated && <span className="chip-warn" title="Traffy keeps up to 20 MB of each body.">Truncated</span>}
        {body.displayTruncated && <span className="chip-warn" title="Only the start is shown. Save to get all of it.">Showing first {bytes(body.bytes.length)}</span>}
        <div className="toolbar-spacer" />
        {kind !== "image" && kind !== "binary" && <Button size="sm" variant="ghost" icon="copy" title="Copy" onClick={copy} />}
        <Button size="sm" variant="ghost" icon="download" title="Save to a file…" onClick={() => void save()} />
      </div>
      <div className="body-content">
        {kind === "image" && imgUrl && (
          <div className="image-preview">
            <img
              src={imgUrl}
              alt=""
              onLoad={(e) => setImgSize(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)}
              onError={() => setImgSize("can't display")}
            />
          </div>
        )}
        {kind === "json" &&
          (highlighted !== null ? (
            <pre className="code" dangerouslySetInnerHTML={{ __html: highlighted }} />
          ) : (
            <pre className="code">{mode === "pretty" ? pretty : text}</pre>
          ))}
        {kind === "markup" && (mode === "preview" || previewed) && (
          <div className="preview-slot" hidden={mode !== "preview"}>
            <HtmlPreview html={text!} url={url} />
          </div>
        )}
        {kind === "markup" && mode === "pretty" && tooBig && (
          <div className="pane-note">Too large to format ({bytes(text!.length)}). Showing it as received.</div>
        )}
        {kind === "markup" &&
          mode === "pretty" &&
          (markupHtml !== null ? (
            <pre className="code pretty lines" dangerouslySetInnerHTML={{ __html: markupHtml }} />
          ) : (
            <pre className={cx("code", markup !== null && "pretty")}>{markup ?? text}</pre>
          ))}
        {kind === "markup" && mode === "raw" && <pre className="code">{text}</pre>}
        {kind === "form" && (mode === "pretty" ? <KeyValues rows={formItems(text!)} empty="No fields" /> : <pre className="code">{text}</pre>)}
        {kind === "text" && <pre className="code">{text}</pre>}
        {kind === "binary" && (
          <>
            <pre className="code hex">{hexDump(body.bytes)}</pre>
            {body.bytes.length > HEX_LIMIT && <div className="pane-note">Showing the first 64 KB. Save the body to see all of it.</div>}
          </>
        )}
      </div>
    </div>
  );
}
