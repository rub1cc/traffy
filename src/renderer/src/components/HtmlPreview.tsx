import { useEffect, useState } from "react";
import { engine } from "../lib/engine";
import { utf8 } from "../lib/util";

// Renders a captured HTML page the way a browser would, without running it:
// - the frame is sandboxed (no scripts, forms, popups or navigation) and inherits the app's CSP,
//   so it can't reach the network either;
// - stylesheets, images and the fonts/images their CSS points at are filled in from responses
//   Traffy already captured, inlined as <style> text and data: URLs.

type Built = { doc: string; found: number; wanted: number };

const DROP = [
  "script",
  "base",
  "meta[http-equiv]",
  'link[rel~="preload"]',
  'link[rel~="modulepreload"]',
  'link[rel~="prefetch"]',
  'link[rel~="dns-prefetch"]',
  'link[rel~="preconnect"]',
  'link[rel~="manifest"]',
  "picture > source",
].join(",");

const CSS_URL = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;

function absolute(u: string, base: string): string | null {
  try {
    const x = new URL(u.trim(), base);
    x.hash = "";
    return x.protocol === "http:" || x.protocol === "https:" ? x.href : null;
  } catch {
    return null;
  }
}

function dataUrl(bytes: Uint8Array, type: string): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type || "application/octet-stream"};base64,${btoa(bin)}`;
}

async function fetchAssets(urls: string[]): Promise<Map<string, { bytes: Uint8Array; type: string }>> {
  const unique = [...new Set(urls)];
  const out = new Map<string, { bytes: Uint8Array; type: string }>();
  if (!unique.length) return out;
  const got = await engine.call("assets", unique);
  unique.forEach((u, i) => {
    const a = got[i];
    if (a) out.set(u, a);
  });
  return out;
}

async function build(html: string, pageUrl: string): Promise<Built> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(DROP).forEach((el) => el.remove());
  doc.querySelectorAll("[srcset]").forEach((el) => el.removeAttribute("srcset"));
  doc.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) if (a.name.startsWith("on")) el.removeAttribute(a.name);
  });

  // Round 1: stylesheets and images.
  const links = [...doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')];
  const imgs = [...doc.querySelectorAll<HTMLImageElement>("img[src], input[type=image][src], video[poster]")];
  const linkUrls = links.map((l) => absolute(l.getAttribute("href")!, pageUrl));
  const imgAttr = (el: Element) => (el.tagName === "VIDEO" ? "poster" : "src");
  const imgUrls = imgs.map((el) => absolute(el.getAttribute(imgAttr(el))!, pageUrl));
  const first = await fetchAssets([...linkUrls, ...imgUrls].filter((u): u is string => !!u));

  let found = 0;
  const wanted = links.length + imgs.length;
  const sheets: { el: HTMLStyleElement | Element; base: string; attr?: boolean }[] = [];

  links.forEach((link, i) => {
    const url = linkUrls[i];
    const asset = url ? first.get(url) : undefined;
    if (!asset) return link.remove();
    found++;
    const style = doc.createElement("style");
    const media = link.getAttribute("media");
    if (media) style.setAttribute("media", media);
    style.textContent = utf8(asset.bytes) ?? "";
    link.replaceWith(style);
    sheets.push({ el: style, base: url! });
  });
  imgs.forEach((el, i) => {
    const url = imgUrls[i];
    const asset = url ? first.get(url) : undefined;
    if (!asset) return;
    found++;
    el.setAttribute(imgAttr(el), dataUrl(asset.bytes, asset.type));
  });

  // Round 2: fonts and images that the CSS points at.
  doc.querySelectorAll("style").forEach((el) => {
    if (!sheets.some((s) => s.el === el)) sheets.push({ el, base: pageUrl });
  });
  doc.querySelectorAll("[style]").forEach((el) => sheets.push({ el, base: pageUrl, attr: true }));
  const cssText = (s: (typeof sheets)[number]) => (s.attr ? s.el.getAttribute("style") ?? "" : s.el.textContent ?? "");
  const refs: string[] = [];
  for (const s of sheets) {
    for (const m of cssText(s).matchAll(CSS_URL)) {
      const u = !m[2].startsWith("data:") ? absolute(m[2], s.base) : null;
      if (u) refs.push(u);
    }
  }
  const second = await fetchAssets(refs.slice(0, 300));
  for (const s of sheets) {
    const text = cssText(s).replace(CSS_URL, (all, _q: string, ref: string) => {
      if (ref.startsWith("data:")) return all;
      const u = absolute(ref, s.base);
      const asset = u ? second.get(u) : undefined;
      return asset ? `url("${dataUrl(asset.bytes, asset.type)}")` : "url()";
    });
    if (s.attr) s.el.setAttribute("style", text);
    else s.el.textContent = text;
  }

  // Links open nowhere: the sandbox blocks the popups this asks for.
  const base = doc.createElement("base");
  base.setAttribute("target", "_blank");
  doc.head.prepend(base);

  return { doc: `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`, found, wanted };
}

export function HtmlPreview({ html, url }: { html: string; url: string }) {
  const [built, setBuilt] = useState<Built | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setBuilt(null);
    setFailed(false);
    build(html, url).then(
      (b) => live && setBuilt(b),
      () => live && setFailed(true)
    );
    return () => {
      live = false;
    };
  }, [html, url]);

  if (failed) return <div className="pane-empty">This page can't be previewed. Use Pretty or Raw to read it.</div>;
  if (!built) return <div className="pane-empty">Rendering…</div>;
  return (
    <div className="html-preview">
      <iframe title="Page preview" sandbox="" srcDoc={built.doc} />
      <div
        className="pane-note"
        title="The preview never runs the page's scripts or loads anything from the network. Open the page with capture on to fill in missing styles and images."
      >
        Scripts are off.
        {built.wanted > 0 && ` ${built.found} of ${built.wanted} styles and images came from captured traffic.`}
      </div>
    </div>
  );
}
