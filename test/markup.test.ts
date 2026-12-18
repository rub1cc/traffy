import { describe, expect, it } from "vitest";
import { __test, highlightHtml, looksLikeMarkup, prettyHtml } from "../src/renderer/src/lib/markup";

describe("HTML pretty-printing", () => {
  it("is lossless when tokenizing", () => {
    const src = `<!DOCTYPE html><html><head><meta charSet="utf-8"/><title>A &amp; B</title><script>if (a<b && c>d) x("</div>")</script></head>
<body class="x"><!-- note --><p>one<p>two<ul><li>a<li>b</ul> 3 < 4 <br><pre>  keep
   this</pre></body></html>`;
    expect(__test.tokenize(src).map((t) => t.s).join("")).toBe(src);
  });

  it("indents children and keeps short text-only elements on one line", () => {
    const out = prettyHtml(`<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/><title>Visit  guide</title></head><body><div id="a"><span>Hi</span><img src="/x.png"></div></body></html>`);
    expect(out).toBe(
      [
        "<!DOCTYPE html>",
        '<html lang="en">',
        "  <head>",
        '    <meta charSet="utf-8"/>',
        "    <title>Visit guide</title>",
        "  </head>",
        "  <body>",
        '    <div id="a">',
        "      <span>Hi</span>",
        '      <img src="/x.png">',
        "    </div>",
        "  </body>",
        "</html>",
      ].join("\n")
    );
  });

  it("keeps script content, pre whitespace and attributes with > intact", () => {
    const out = prettyHtml(`<div><script async="" src="/a.js"></script><script>\n    if (a<b) go("</p>");\n    done();\n  </script><pre>  a\n b</pre><a title="x>y" href="#">go</a></div>`);
    expect(out).toBe(
      [
        "<div>",
        '  <script async="" src="/a.js"></script>',
        "  <script>",
        '    if (a<b) go("</p>");',
        "    done();",
        "  </script>",
        "  <pre>  a\n b</pre>",
        '  <a title="x>y" href="#">go</a>',
        "</div>",
      ].join("\n")
    );
  });

  it("recovers from unclosed and stray tags", () => {
    expect(prettyHtml("<ul><li>a<li>b</ul><p>end")).toBe(["<ul>", "  <li>", "    a", "  <li>", "    b", "</ul>", "<p>", "  end"].join("\n"));
    expect(prettyHtml("</div><span>x</span>")).toBe(["</div>", "<span>x</span>"].join("\n"));
  });

  it("formats XML and SVG", () => {
    expect(prettyHtml(`<?xml version="1.0"?><feed><entry><id>1</id></entry><x/></feed>`)).toBe(
      ['<?xml version="1.0"?>', "<feed>", "  <entry>", "    <id>1</id>", "  </entry>", "  <x/>", "</feed>"].join("\n")
    );
  });

  it("highlights without changing the text", () => {
    const src = `<a href="/x?a=1&b=2" data-x='y'>T &amp; <b>U</b></a><!-- c -->`;
    const html = highlightHtml(src);
    expect(html).toContain('<span class="j-key">a</span>');
    expect(html).toContain('<span class="j-lit">href</span>=<span class="j-str">"/x?a=1&amp;b=2"</span>');
    expect(html).toContain('<span class="h-com">&lt;!-- c --&gt;</span>');
    const text = html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    expect(text).toBe(src);
  });

  it("detects markup", () => {
    expect(looksLikeMarkup("  <!DOCTYPE html><html>")).toBe(true);
    expect(looksLikeMarkup('<svg xmlns="x">')).toBe(true);
    expect(looksLikeMarkup("<div>hi</div>")).toBe(true);
    expect(looksLikeMarkup("a < b")).toBe(false);
    expect(looksLikeMarkup("{\"a\":1}")).toBe(false);
  });
});
