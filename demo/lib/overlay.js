// Injected into the app page by the recorder. Draws only presentation on top of the real UI:
// a cursor with click ripples, the title cards, and the macOS window buttons (the real ones are
// drawn by the OS outside the page, so the capture wouldn't show them). It never changes the app.
(() => {
  if (window.__demo) return;
  const root = document.createElement("div");
  root.id = "demo-overlay";
  root.innerHTML = `
<style>
  #demo-overlay { position: fixed; inset: 0; z-index: 2147483600; pointer-events: none; font-family: var(--sans); }
  #demo-overlay .lights { position: absolute; left: 18px; top: 17px; display: flex; gap: 8px; }
  #demo-overlay .lights i { width: 12px; height: 12px; border-radius: 50%; box-shadow: inset 0 0 0 0.5px rgba(0,0,0,.25); }
  #demo-cursor { position: absolute; left: 0; top: 0; width: 22px; height: 22px; opacity: 0; transition: opacity .25s;
    filter: drop-shadow(0 1px 1.5px rgba(0,0,0,.55)); will-change: transform; }
  #demo-cursor.on { opacity: 1; }
  .demo-ripple { position: absolute; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%;
    border: 2px solid rgba(255,255,255,.85); background: rgba(255,255,255,.12); animation: demo-ripple .5s ease-out forwards; }
  .demo-ripple.right { border-color: rgba(82,168,255,.95); background: rgba(82,168,255,.16); }
  @keyframes demo-ripple { from { transform: scale(.35); opacity: 1; } to { transform: scale(1.25); opacity: 0; } }
  /* Two-step fades, so a card's text never sits over the app: in, the backdrop covers the app before
     the text appears; out, the text goes before the backdrop uncovers the app. */
  .demo-card { position: absolute; inset: 0; display: grid; place-items: center; background: #0a0a0a; color: var(--fg);
    opacity: 0; transition: opacity .35s ease .3s; }
  .demo-card.on { opacity: 1; transition-delay: 0s; }
  .demo-card > * { opacity: 0; transition: opacity .3s ease; }
  .demo-card.on > * { opacity: 1; transition-delay: .35s; }
  .demo-card .center { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 18px; }
  .demo-card h1 { margin: 0; font-size: 44px; font-weight: 600; letter-spacing: -0.03em; }
  .demo-card p { margin: 0; font-size: 21px; color: var(--muted); letter-spacing: -0.01em; }
  .demo-card .icon { width: 132px; height: 132px; }
  .demo-card .brand { display: flex; align-items: center; gap: 16px; font-size: 56px; font-weight: 600; letter-spacing: -0.04em; }
  .demo-card .outro .tagline { font-size: 26px; color: var(--fg); }
  .demo-card .os { font-size: 15px; color: var(--faint); letter-spacing: .02em; }
  /* Problem card: a stream of requests scrolling past, one of them failing. */
  .demo-problem { display: grid; grid-template-columns: 1fr 1fr; gap: 72px; align-items: center; width: 1180px; }
  .demo-problem .copy { display: flex; flex-direction: column; gap: 16px; }
  .demo-problem h1 { font-size: 40px; line-height: 1.15; }
  .demo-stream { height: 460px; overflow: hidden; border: 1px solid var(--line); border-radius: 12px; background: #0e0e0e; position: relative;
    -webkit-mask-image: linear-gradient(transparent, #000 18%, #000 82%, transparent); }
  .demo-stream .rows { position: absolute; left: 0; right: 0; top: 0; animation: demo-scroll 7s linear forwards; }
  .demo-stream .r { display: grid; grid-template-columns: 52px 64px 1fr 70px; gap: 10px; padding: 0 18px; height: 32px; align-items: center;
    font: 14px var(--mono); color: var(--muted); border-bottom: 1px solid #161616; }
  .demo-stream .r b { font-weight: 500; color: var(--green); }
  .demo-stream .r .m { color: var(--accent); }
  .demo-stream .r .t { color: var(--faint); text-align: right; }
  .demo-stream .r.bad { background: rgba(255,97,102,.08); color: var(--fg); animation: demo-blink 1.1s ease-in-out 2.4s 3; }
  .demo-stream .r.bad b { color: var(--red); }
  @keyframes demo-scroll { from { transform: translateY(0); } to { transform: translateY(-820px); } }
  @keyframes demo-blink { 50% { background: rgba(255,97,102,.22); } }
</style>
<div class="lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div>
<svg id="demo-cursor" viewBox="0 0 22 22"><path d="M4 2.5v15.2l3.9-3.7 2.6 6 2.7-1.2-2.6-5.9h5.4L4 2.5z" fill="#fff" stroke="#111" stroke-width="1.2" stroke-linejoin="round"/></svg>`;
  document.documentElement.appendChild(root);
  if (document.documentElement.dataset.platform !== "darwin") root.querySelector(".lights").remove();

  const cursor = root.querySelector("#demo-cursor");
  let pos = { x: 720, y: 460 };
  const place = () => (cursor.style.transform = `translate(${pos.x - 4}px, ${pos.y - 2.5}px)`);
  place();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  const cards = {};
  const card = (id, html) => {
    const el = document.createElement("div");
    el.className = "demo-card";
    el.innerHTML = html;
    root.insertBefore(el, cursor);
    cards[id] = el;
  };

  window.__demo = {
    init({ icon, problemRows }) {
      const rows = problemRows
        .map(([s, m, p, t, bad]) => `<div class="r${bad ? " bad" : ""}"><b>${s}</b><span class="m">${m}</span><span>${p}</span><span class="t">${t}</span></div>`)
        .join("");
      card(
        "problem",
        `<div class="demo-problem"><div class="copy"><h1>Your app makes hundreds of requests.</h1><p>When one goes wrong, which one was it?</p></div>
         <div class="demo-stream"><div class="rows">${rows}</div></div></div>`
      );
      card("logo", `<div class="center"><img class="icon" src="${icon}"><div class="brand">Traffy</div><p>See and change every request your apps make.</p></div>`);
      card(
        "outro",
        `<div class="center outro"><img class="icon" src="${icon}"><div class="brand">Traffy</div>
         <p class="tagline">Capture your HTTP traffic, easily.</p><div class="os">macOS · Windows · Linux</div></div>`
      );
    },
    show(id) {
      for (const [k, el] of Object.entries(cards)) el.classList.toggle("on", k === id);
    },
    hideCards() {
      for (const el of Object.values(cards)) el.classList.remove("on");
    },
    cursor(on) {
      cursor.classList.toggle("on", on);
    },
    moveTo(x, y, ms) {
      const from = { ...pos };
      const t0 = performance.now();
      return new Promise((resolve) => {
        const step = (now) => {
          const t = Math.min(1, (now - t0) / ms);
          const k = ease(t);
          // A slight arc reads as a hand movement rather than a straight machine line.
          const arc = Math.sin(Math.PI * k) * Math.min(40, Math.hypot(x - from.x, y - from.y) * 0.08);
          pos = { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k - arc };
          place();
          if (t < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
    },
    ripple(right) {
      const r = document.createElement("div");
      r.className = "demo-ripple" + (right ? " right" : "");
      r.style.left = pos.x + "px";
      r.style.top = pos.y + "px";
      root.insertBefore(r, cursor);
      setTimeout(() => r.remove(), 600);
    },
    /** Centre (and box) of the first visible element matching `selector` whose text includes `text`. */
    find(selector, text, nth = 0) {
      const all = [...document.querySelectorAll(selector)].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (!text || el.textContent.includes(text));
      });
      const el = all[nth];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
    },
  };
})();
