// Pretty-printing and highlighting for HTML, XML and SVG bodies.
// One lossless tokenizer feeds both: joining the tokens gives back the input exactly.

type Token =
  | { t: "open"; s: string; name: string; selfClose: boolean }
  | { t: "close"; s: string; name: string }
  | { t: "text"; s: string }
  | { t: "comment"; s: string }
  | { t: "decl"; s: string }
  | { t: "raw"; s: string };

/** Elements whose content is kept as is: not parsed for tags (script, style) or whitespace-sensitive (pre, textarea). */
const RAW = new Set(["script", "style", "textarea", "pre"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements HTML lets you leave unclosed: a new sibling of the same name closes the previous one. */
const AUTO_CLOSE = new Set(["li", "p", "dt", "dd", "tr", "td", "th", "option"]);
const INLINE_MAX = 120;
const INDENT = "  ";

function tagEnd(src: string, from: number): number {
  let quote = "";
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let text = 0; // start of pending text
  const flushText = (end: number) => {
    if (end > text) out.push({ t: "text", s: src.slice(text, end) });
  };
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    const next = src[lt + 1] ?? "";
    let end = -1;
    let token: Token | null = null;
    if (src.startsWith("<!--", lt)) {
      const close = src.indexOf("-->", lt + 4);
      end = close < 0 ? src.length - 1 : close + 2;
      token = { t: "comment", s: src.slice(lt, end + 1) };
    } else if (src.startsWith("<![CDATA[", lt)) {
      const close = src.indexOf("]]>", lt + 9);
      end = close < 0 ? src.length - 1 : close + 2;
      token = { t: "raw", s: src.slice(lt, end + 1) };
    } else if (next === "!" || next === "?") {
      end = tagEnd(src, lt + 2);
      if (end >= 0) token = { t: "decl", s: src.slice(lt, end + 1) };
    } else if (next === "/" || /[A-Za-z]/.test(next)) {
      end = tagEnd(src, lt + 1);
      const m = end >= 0 ? /^<\/?([A-Za-z][\w:.-]*)/.exec(src.slice(lt, Math.min(end + 1, lt + 80))) : null;
      if (m) {
        const s = src.slice(lt, end + 1);
        const name = m[1].toLowerCase();
        token = next === "/" ? { t: "close", s, name } : { t: "open", s, name, selfClose: /\/\s*>$/.test(s) };
      }
    }
    if (!token) {
      i = lt + 1; // a stray "<" is text
      continue;
    }
    flushText(lt);
    out.push(token);
    i = text = end + 1;
    if (token.t === "open" && RAW.has(token.name) && !token.selfClose) {
      const re = new RegExp(`</${token.name}\\s*>`, "ig");
      re.lastIndex = i;
      const m = re.exec(src);
      const stop = m ? m.index : src.length;
      if (stop > i) out.push({ t: "raw", s: src.slice(i, stop) });
      if (m) out.push({ t: "close", s: m[0], name: token.name });
      i = text = m ? m.index + m[0].length : src.length;
    }
  }
  flushText(src.length);
  return out;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Strip blank edge lines and the indent common to the rest. */
function dedent(s: string): string[] {
  const lines = s.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const indent = Math.min(...lines.filter(Boolean).map((l) => /^\s*/.exec(l)![0].length));
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
}

/** Does this text look like markup rather than plain text? */
export function looksLikeMarkup(text: string): boolean {
  return /^\s*<(?:!doctype|html|\?xml|svg|[a-z][\w:-]*[\s>/])/i.test(text.slice(0, 512));
}

/** One element per line, children indented. Text-only elements that fit stay on one line; script, style, pre and textarea keep their content. */
export function prettyHtml(src: string): string {
  const toks = tokenize(src);
  const lines: string[] = [];
  const stack: string[] = [];
  const pad = () => INDENT.repeat(stack.length);
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if (tk.t === "text") {
      const t = squash(tk.s);
      if (t) lines.push(pad() + t);
    } else if (tk.t === "comment" || tk.t === "decl") {
      lines.push(pad() + tk.s.trim());
    } else if (tk.t === "raw") {
      for (const l of dedent(tk.s)) lines.push(l ? pad() + l : "");
    } else if (tk.t === "close") {
      const at = stack.lastIndexOf(tk.name);
      if (at >= 0) stack.length = at; // also closes anything left open inside it
      lines.push(pad() + tk.s);
    } else {
      if (AUTO_CLOSE.has(tk.name) && stack[stack.length - 1] === tk.name) stack.pop();
      if (tk.selfClose || VOID.has(tk.name)) {
        lines.push(pad() + tk.s);
        continue;
      }
      const a = toks[k + 1];
      const b = toks[k + 2];
      // <pre> and <textarea> are printed exactly as they came, whitespace included.
      if ((tk.name === "pre" || tk.name === "textarea") && (a?.t === "raw" || a?.t === "close")) {
        const close = a.t === "close" ? a : b?.t === "close" ? b : null;
        lines.push(pad() + tk.s + (a.t === "raw" ? a.s : "") + (close?.s ?? ""));
        k += close ? (a.t === "close" ? 1 : 2) : 1;
        if (!close) stack.push(tk.name);
        continue;
      }
      if (a?.t === "close" && a.name === tk.name) {
        lines.push(pad() + tk.s + a.s);
        k += 1;
        continue;
      }
      if ((a?.t === "text" || (a?.t === "raw" && !a.s.includes("\n"))) && b?.t === "close" && b.name === tk.name) {
        const t = a.t === "text" ? squash(a.s) : a.s.trim();
        if (tk.s.length + t.length + b.s.length <= INLINE_MAX) {
          lines.push(pad() + tk.s + t + b.s);
          k += 2;
          continue;
        }
      }
      lines.push(pad() + tk.s);
      stack.push(tk.name);
    }
  }
  return lines.join("\n");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function highlightTag(s: string): string {
  const m = /^(<\/?)([^\s/>]+)/.exec(s)!;
  const attrs = s.slice(m[0].length).replace(
    /([^\s=/>"']+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s>]+)?|([\s\S])/g,
    (_all, name: string | undefined, eq: string | undefined, value: string | undefined, other: string | undefined) => {
      if (other !== undefined) return other === ">" || other === "/" ? `<span class="h-punct">${esc(other)}</span>` : esc(other);
      return `<span class="j-lit">${esc(name!)}</span>${eq ?? ""}${value ? `<span class="j-str">${esc(value)}</span>` : ""}`;
    }
  );
  return `<span class="h-punct">${esc(m[1])}</span><span class="j-key">${esc(m[2])}</span>${attrs}`;
}

/** Markup with tag names, attributes, values and comments coloured. Output is HTML-escaped. */
export function highlightHtml(src: string): string {
  let out = "";
  for (const tk of tokenize(src)) {
    if (tk.t === "open" || tk.t === "close") out += highlightTag(tk.s);
    else if (tk.t === "comment" || tk.t === "decl") out += `<span class="h-com">${esc(tk.s)}</span>`;
    else out += esc(tk.s);
  }
  return out;
}

/**
 * highlightHtml split into one <div class="hl"> per line, each carrying its indent as --i,
 * so a long line that wraps continues under its own indentation instead of at the left edge.
 */
export function highlightHtmlLines(src: string): string {
  const html = highlightHtml(src);
  const lines: string[] = [];
  let open: string[] = []; // spans still open at the end of the previous line
  for (const raw of html.split("\n")) {
    const indent = /^ */.exec(raw)![0].length;
    lines.push(`<div class="hl" style="--i:${indent}">${open.join("")}${raw}${"</span>".repeat(open.length + depthChange(raw))}</div>`);
    open = stillOpen(open, raw);
  }
  return lines.join("");
}

/** How many more spans this line opens than it closes (only spans are emitted, never nested across tags). */
function depthChange(line: string): number {
  return (line.match(/<span /g)?.length ?? 0) - (line.match(/<\/span>/g)?.length ?? 0);
}

function stillOpen(prev: string[], line: string): string[] {
  const stack = [...prev];
  for (const m of line.matchAll(/<span [^>]*>|<\/span>/g)) {
    if (m[0] === "</span>") stack.pop();
    else stack.push(m[0]);
  }
  return stack;
}

export const __test = { tokenize };
