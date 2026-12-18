// A small code editor for bodies and JSON: a native textarea over a syntax-highlighted layer.
// The textarea owns typing, selection, IME and undo; the layer under it only paints colours.
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cx, usePref } from "../lib/util";
import { escapeHtml, highlightJson } from "./BodyView";
import { Button, Icon, Modal } from "./ui";

/** Above this, repainting every keystroke costs more than it helps; the editor is a plain textarea. */
const LAYER_LIMIT = 300_000;

/** One row per line, so line numbers follow wrapped lines and a broken string can't colour the rest. */
function renderLines(text: string, json: boolean): string {
  let out = "";
  for (const line of text.split("\n")) out += `<div class="cl">${json ? highlightJson(line) : escapeHtml(line)}</div>`;
  return out;
}

export const looksLikeJSON = (s: string) => {
  const c = s.trimStart()[0];
  return c === "{" || c === "[";
};

export function jsonError(s: string): string | null {
  if (s.length > 5_000_000) return null;
  try {
    JSON.parse(s);
    return null;
  } catch (e) {
    return (e as Error).message.replace(/^JSON\.parse: /, "");
  }
}

/** Re-indents JSON text without parsing values, so large numbers and key order survive. */
export function formatJSON(s: string, minify: boolean): string {
  let out = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  const nl = () => (minify ? "" : "\n" + "  ".repeat(depth));
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === " " || c === "\n" || c === "\r" || c === "\t") continue;
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "{" || c === "[") {
      // Keep empty containers on one line.
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === (c === "{" ? "}" : "]")) {
        out += c + s[j];
        i = j;
        continue;
      }
      depth++;
      out += c + nl();
    } else if (c === "}" || c === "]") {
      depth--;
      out += nl() + c;
    } else if (c === ",") {
      out += c + nl();
    } else if (c === ":") {
      out += minify ? ":" : ": ";
    } else {
      out += c;
    }
  }
  return out;
}

/** Inserts text at the caret through the editing stack, so ⌘Z undoes it. */
function insert(text: string, el: HTMLTextAreaElement, onChange: (v: string) => void) {
  // execCommand is deprecated but is still the only way to edit a textarea and keep native undo.
  if (!document.execCommand("insertText", false, text)) {
    const { selectionStart: a, selectionEnd: b, value } = el;
    onChange(value.slice(0, a) + text + value.slice(b));
  }
}

/** Replaces all of the textarea's text, undoably. */
function replaceAll(el: HTMLTextAreaElement, text: string, onChange: (v: string) => void) {
  el.focus();
  el.select();
  insert(text, el, onChange);
  el.setSelectionRange(0, 0);
  el.scrollTop = 0;
}

/** Enter keeps the line's indent, adds a level after an opener, and splits `{|}` onto three lines. */
function onEnter(el: HTMLTextAreaElement, onChange: (v: string) => void): boolean {
  const { selectionStart: a, selectionEnd: b, value } = el;
  if (a !== b) return false;
  const lineStart = value.lastIndexOf("\n", a - 1) + 1;
  const indent = /^[ \t]*/.exec(value.slice(lineStart, a))![0];
  const before = value.slice(lineStart, a).trimEnd().slice(-1);
  const after = value.slice(a).match(/^[ \t]*(.)/)?.[1];
  const opens = before === "{" || before === "[";
  if (opens && after === (before === "{" ? "}" : "]")) {
    insert(`\n${indent}  \n${indent}`, el, onChange);
    const caret = a + 1 + indent.length + 2;
    el.setSelectionRange(caret, caret);
  } else {
    insert(`\n${indent}${opens ? "  " : ""}`, el, onChange);
  }
  return true;
}

/** Shift-Tab removes up to two spaces of indent from the caret's line. */
function outdent(el: HTMLTextAreaElement, onChange: (v: string) => void) {
  const { selectionStart: a, value } = el;
  const lineStart = value.lastIndexOf("\n", a - 1) + 1;
  const n = /^ {1,2}/.exec(value.slice(lineStart))?.[0].length ?? 0;
  if (!n) return;
  el.setSelectionRange(lineStart, lineStart + n);
  insert("", el, onChange);
  const caret = Math.max(lineStart, a - n);
  el.setSelectionRange(caret, caret);
}

/**
 * Editor surface only: a layer that paints line numbers and colours, under a textarea whose own
 * text is transparent. Without either feature (or past LAYER_LIMIT) it is a plain textarea.
 */
export function CodeInput({
  value,
  onChange,
  highlight,
  lineNumbers = false,
  wrap,
  rows = 10,
  placeholder,
  className,
  inputRef,
  onKeyDown,
}: {
  value: string;
  onChange: (v: string) => void;
  highlight: boolean;
  lineNumbers?: boolean;
  wrap: boolean;
  rows?: number;
  placeholder?: string;
  className?: string;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = inputRef ?? own;
  const layer = useRef<HTMLPreElement>(null);
  const layered = (highlight || lineNumbers) && value.length <= LAYER_LIMIT;
  const html = useMemo(() => (layered ? renderLines(value, highlight) : ""), [layered, highlight, value]);
  const digits = useMemo(() => (lineNumbers ? Math.max(2, String(value.split("\n").length).length) : 0), [lineNumbers, value]);

  const sync = () => {
    const t = ref.current;
    const l = layer.current;
    if (t && l) {
      l.scrollTop = t.scrollTop;
      l.scrollLeft = t.scrollLeft;
      // Line numbers stay put when the code scrolls sideways.
      l.style.setProperty("--sx", `${t.scrollLeft}px`);
    }
  };
  useLayoutEffect(sync, [html, wrap]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const el = e.currentTarget;
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) outdent(el, onChange);
      else insert("  ", el, onChange);
    } else if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
      if (onEnter(el, onChange)) e.preventDefault();
    }
  };

  return (
    <div
      className={cx("code-input", wrap && "wrap", layered && "layered", layered && lineNumbers && "numbered", className)}
      style={{ "--digits": digits } as React.CSSProperties}
    >
      {layered && <pre ref={layer} className="code-input-layer" aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />}
      <textarea
        ref={ref}
        className="code-input-text"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={rows}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={sync}
        onKeyDown={onKey}
      />
    </div>
  );
}

/** Body editor with JSON status, Wrap, Format/Minify and an expand-to-modal button. */
export function CodeArea({
  value,
  onChange,
  language = "auto",
  rows = 10,
  placeholder,
  title = "Body",
  expandable = true,
  fill = false,
}: {
  value: string;
  onChange: (v: string) => void;
  language?: "auto" | "json" | "plain";
  rows?: number;
  placeholder?: string;
  title?: string;
  expandable?: boolean;
  /** Grow to the parent's height instead of sizing by rows. */
  fill?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [wrap, setWrap] = usePref("editorWrap", false);
  const [expanded, setExpanded] = useState(false);
  const plain = language === "plain";
  const json = language === "json" || (language === "auto" && looksLikeJSON(value));
  const error = json ? jsonError(value) : null;
  const blank = !value.trim();

  const format = (minify: boolean) => {
    if (!ref.current || error) return;
    replaceAll(ref.current, formatJSON(value, minify), onChange);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "F" && e.altKey && e.shiftKey && json) {
      e.preventDefault();
      format(false);
    }
  };

  return (
    <div className={cx("code-area", plain && "plain", fill && "fill")}>
      <CodeInput
        inputRef={ref}
        value={value}
        onChange={onChange}
        highlight={json}
        lineNumbers={!plain}
        wrap={wrap || plain}
        rows={rows}
        placeholder={placeholder}
        onKeyDown={onKey}
      />
      {!plain && (
        <div className="code-area-bar">
          {json &&
            (blank ? (
              <span className="code-status">JSON</span>
            ) : error ? (
              <span className="code-status bad" title={error}>
                <Icon name="warning" size={12} />
                <span>{error}</span>
              </span>
            ) : (
              <span className="code-status ok">
                <Icon name="check" size={12} />
                <span>Valid JSON</span>
              </span>
            ))}
          <span className="tools-spacer" />
          <label className="check code-check">
            <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} />
            Wrap
          </label>
          {json && (
            <>
              <button className="code-btn" disabled={!!error || blank} title="Remove all whitespace" onClick={() => format(true)}>
                Minify
              </button>
              <button className="code-btn" disabled={!!error || blank} title="Pretty-print JSON (⌥⇧F)" onClick={() => format(false)}>
                Format
              </button>
            </>
          )}
          {expandable && (
            <button className="code-btn code-btn-icon" title="Open in a larger editor" onClick={() => setExpanded(true)}>
              <Icon name="external" size={13} />
            </button>
          )}
        </div>
      )}
      {expanded && (
        <Modal
          title={title}
          className="code-modal"
          onClose={() => setExpanded(false)}
          footer={
            <>
              <span className="hint">Changes apply as you type.</span>
              <Button variant="primary" onClick={() => setExpanded(false)}>
                Done
              </Button>
            </>
          }
        >
          <CodeArea value={value} onChange={onChange} language={language} rows={28} expandable={false} />
        </Modal>
      )}
    </div>
  );
}
