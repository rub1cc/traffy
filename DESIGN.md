# Design language

Shared by **Lokal** and **Traffy**. Extracted from Lokal's renderer (`lokal/src/renderer/src/styles.css`,
`ui.tsx`, `App.tsx`) so both apps look and read like one family. Traffy-specific additions are marked
**(Traffy)** and only exist because a dense traffic inspector needs them.

## Principles

1. **Dark only.** One theme, tuned once. `color-scheme: dark`, and the main process sets
   `nativeTheme.themeSource = "dark"` so native menus, dialogs and scrollbars match.
2. **Neutral grays, one accent.** Structure comes from hairline borders and small steps in gray, not
   from color. Blue (`--accent`) is reserved for links, focus rings and "selected". Green, amber and
   red only ever mean status.
3. **Quiet chrome, loud content.** Buttons are outlined or ghost by default. There is at most one
   primary (white) button per view, and it is the next step.
4. **Text-first.** Labels say what happens, in sentence case: "Trust certificate", "Start capture",
   "Remove certificate". No ALL CAPS, no exclamation marks, no "Successfully".
5. **Fast.** No animation longer than 160 ms; nothing animates on scroll. Lists that can grow are
   virtualized.

## Tokens

```css
:root {
  color-scheme: dark;
  /* surfaces, darkest to lightest */
  --bg: #0a0a0a;          /* window, inputs, table header */
  --sidebar: #0a0a0a;
  --surface: #111111;     /* cards, banners, modals, table body */
  --raised: #171717;      /* menus, toasts, hovered buttons, inline code */
  /* text */
  --fg: #ededed;
  --muted: #a1a1a1;       /* secondary text, inactive nav */
  --faint: #737373;       /* labels, hints, counts, placeholders-ish */
  /* lines and states */
  --line: #1f1f1f;        /* hairlines inside a surface */
  --line-strong: #2e2e2e; /* control borders, modal border */
  --hover: rgba(255, 255, 255, 0.04);
  --active: rgba(255, 255, 255, 0.07);  /* selected row / nav item */
  /* color */
  --accent: #52a8ff;
  --accent-soft: rgba(82, 168, 255, 0.14);
  --primary: #ededed;     /* primary button = light gray on dark */
  --primary-fg: #0a0a0a;
  --green: #45d483;
  --amber: #f5a524;
  --red: #ff6166;
  --red-soft: rgba(255, 97, 102, 0.1);
  --amber-soft: rgba(245, 165, 36, 0.08);
  /* shape */
  --radius: 10px;         /* cards, banners, tables, menus, toasts */
  --control: 7px;         /* buttons, inputs, selects */
  /* type */
  --sans: "Geist Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: "Geist Mono Variable", ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  /* elevation: only floating things get a shadow */
  --shadow: 0 0 0 1px rgba(255, 255, 255, 0.04), 0 16px 48px rgba(0, 0, 0, 0.6);
}
```

Hover border for controls is `#3a3a3a`; focused input border is `#525252` with a
`0 0 0 3px rgba(255,255,255,.06)` ring. Placeholder text is `#525252`. Scrollbar thumbs are `#262626`
(`#3a3a3a` on hover), 10 px wide with a 3 px transparent border, on a transparent track.

Tinted borders are always derived, never new hex values:
`color-mix(in srgb, var(--red) 30%, transparent)` (status badge / error banner border),
`… var(--amber) 25%` (warning banner), `… var(--red) 35%` (danger button hover).

### (Traffy) extension tokens

A traffic inspector needs a few more hues for method and modification markers. They sit at the same
lightness as the core status colors so nothing shouts:

```css
--purple: #bf7af0;   /* breakpoints, paused, "other" methods */
--teal:   #3dd6c6;   /* rewrites, WebSockets */
--purple-soft: rgba(191, 122, 240, 0.12);
--row: 26px;         /* dense table row height */
```

| Meaning | Token |
| --- | --- |
| GET, links, selected, Replayed | `--accent` |
| POST, 2xx, running/capturing OK | `--green` |
| PUT/PATCH, 4xx, Map Local, throttling, warnings | `--amber` |
| DELETE, 5xx, failed, Blocked, Aborted, capture "recording" dot | `--red` |
| Paused / Breakpoint, other methods | `--purple` |
| Rewrite, WebSocket | `--teal` |
| 3xx, CONNECT, encrypted tunnel | `--muted` |

## Typography

- Body: Geist 14px/1.5, `font-feature-settings: "ss01"`, antialiased.
- `h1` 22px / 600 / `-0.025em`; welcome headline 32px / `-0.04em`.
- `h2` (card and section titles) 14px / 600 / `-0.01em`; modal titles 16px.
- Labels 13px / 500 (`.field-label`), hints 12.5px in `--faint`, section labels 12px / 500 in `--faint`.
- Mono (Geist Mono) for anything a user might copy: ports, paths, domains, URLs, headers, bodies,
  numbers in tables. 12.5px in prose (`code`), 11–12px in dense places.
- **(Traffy)** the traffic table uses 12.5px sans rows, 12px mono for host and path, and 11.5px mono
  for number, status, method, size and time, with `font-variant-numeric: tabular-nums`.
- Text is unselectable by default (`user-select: none` on `body`); inputs, code, logs and anything
  in `.mono` are selectable.

## Spacing and layout

- App shell: CSS grid, sidebar **248px** + main. Sidebar and window share `--bg`; a 1px `--line`
  border separates them.
- Sidebar head: 52px min height, `14px 12px 10px 16px` padding; on macOS add 40px top padding so the
  traffic lights sit above the brand (`:root[data-platform="darwin"] .sidebar-head`).
- Sidebar items: 6px/8px padding, 6px radius, 13.5px, `--muted` → `--fg` on hover, `--active`
  background when selected. Footer nav sits under a `--line` border.
- Pages: `padding: 16px 32px 32px`, vertical gap 24px, `h1` + one-line `.lede` (max 60ch) at the top.
- Cards: `--surface`, 1px `--line`, `--radius`, `18px 20px` padding, max-width 720px for forms.
- Gaps follow a 4px grid: 2 / 4 / 6 / 8 / 10 / 12 / 14 / 16 / 20 / 24 / 32.
- The top 20px of `main` is a drag region (`.drag`, `-webkit-app-region: drag`); buttons and links
  inside drag regions opt out.

## Components

**Buttons** (`.btn`): 32px high (26px `.btn-sm`), `--control` radius, 13px / 500.
Variants: secondary (default, outlined on `--bg`), `primary` (light fill, dark text, hover pure white),
`ghost` (no border, `--muted` text), `danger` (red text, red-soft hover). Icon-only buttons are square.
Disabled = 40% opacity. Focus = 2px `--accent` outline, 1px offset.

**Icons**: one inline SVG set, 20×20 viewBox, 1.6 stroke, round caps and joins, `currentColor`.
16px in buttons, 14px in small buttons and menus, 12px for chevrons.

**Inputs**: full width, `--bg` fill, `--line-strong` border, `--control` radius, `7px 10px` padding,
13.5px. Number inputs and code-ish inputs use mono. `.field` stacks label, control, hint/error (gap 6).

**Toggle** (`.switch`): 32×18 pill, `#2e2e2e` off, `--primary` on with a dark knob. Used in a
`.toggle-row` with a label and optional hint on the left.

**Status dot + badge**: 7px dot; running = green with a soft glow, starting = amber pulsing
(1.2s), crashed = red, stopped = `#3a3a3a`. Badges are pills with a 1px tinted border and the dot inside.

**Pill** (`.proxy-pill`): 11px mono, 999px radius, `--line` border, 6px dot. Green dot when the
proxy listens, red text and dot when it doesn't.

**Banner**: `--surface` card in the page flow (not full-bleed), icon in `--accent`, text in
`--muted` with a `<strong>` lead-in in `--fg`, one small action on the right. Error and warning
variants only change the border and icon color.

**Table**: `--surface` body, header row on `--bg` with 12px / 500 `--faint` labels, 1px `--line`
row separators, `--radius` outer corners, hover row = `--hover`.
**(Traffy)** the traffic list is a virtualized div grid with 26px rows and a faint zebra stripe
(`rgba(255,255,255,.012)`); the selected row uses `--accent-soft`, deepened to 22% accent while the
list has keyboard focus. Host and path columns flex; the rest are fixed and resizable.

**Menu** (`⋯`): ghost icon button opens a `--raised` panel with `--line-strong` border, `--shadow`,
4px padding, items 6px/10px with a 14px icon slot. Danger items are red. Arrow keys move focus,
Esc closes, and it opens upward near the window bottom. Context menus reuse the same panel.

**Modal**: blurred `rgba(0,0,0,.6)` backdrop, `--surface` panel, 12px radius, `--line-strong`
border, `--shadow`; head (16px title + close), scrolling body (gap 16), footer on `--bg` with a top
hairline and actions on the right. 540px wide (440px `.modal-sm`). Esc and backdrop click close it.

**Toasts**: bottom-right stack, `--raised`, 6px colored dot (accent / amber / red), auto-dismiss
after 5s (errors 8s), text is selectable.

**Confirm box**: destructive confirmations happen inline in a red-soft box under the button that
asked ("Remove the Lokal certificate from this computer? …" + Cancel / Remove), not in a native
alert.

**Steps** (onboarding): numbered list whose numbers sit in 20px outlined circles in the gutter;
bold lead-in for each step.

## Motion

- `fade` 120ms for backdrops, `rise` 160ms (`translateY(6px) scale(.99)` → none) for modals,
  menus (100ms) and toasts.
- Color/border transitions 120ms; chevrons rotate 120ms; switches 150ms.
- **(Traffy)** while capturing, the capture button's red dot pulses (the shared `pulse` keyframe,
  1.6s) with a soft red glow. Nothing else loops.

## Charts (Traffy)

Charts follow one rule set so they read as part of the UI, not a library default:

- Text never takes a series colour: ticks, labels and legends use `--faint` / `--muted` / `--fg`; the
  colour sits on a swatch beside the text.
- Gridlines are 1px `--line`, solid. Bars are at most 24px wide with a 4px rounded top, square at the
  baseline; stacked segments are separated by a 2px gap, never a stroke. Lines are 2px with a 10% area
  wash; hover markers are 8px dots with a 2px `--surface` ring.
- Every chart has a legend (two or more series), a hover tooltip, and a table view.
- Categorical series use colours validated for colour-blind separation on the dark surface:
  **download `#338ced`, upload `#e76624`**. (`--accent` with `--purple` fails that check, so it is not
  used as a pair.) Request results use the status tokens (`--green` / `--red` / `--amber`), always
  with a label.

## Logo and app icon

- **App icon**: a near-black rounded tile (1024 canvas, 10% inset, corner radius 45% of the half-size),
  `#1a1a1a` at the top fading to `#0a0a0a`, a faint light edge so it reads on dark docks, and the white
  mark centred at about 46% of the canvas height. Both apps render theirs with
  `scripts/make-icons.mjs` (no dependencies) into `resources/icon.png`; electron-builder makes the
  `.icns` / `.ico` from it.
- **Sidebar brand**: the bare mark (no tile) at 17px high in `--fg`, followed by the app name in
  15px / 600.

## Voice

- Explain consequences in one plain sentence, then the action: "Trust the Traffy certificate to see
  HTTPS headers and bodies."
- Name the user's things, not ours: "Requests from apps on this computer will appear here."
- Busy states end with an ellipsis: "Waiting…", "Starting Traffy…".
- Errors say what failed and what to do next: "Port 9090 is already in use. Quit the other copy or
  change the port in Settings."

## Platform

- macOS: `titleBarStyle: "hiddenInset"`, traffic lights at `{ x: 16, y: 18 }`, Dock icon set in dev.
- Windows/Linux: native frame, `autoHideMenuBar: true`.
- Set `document.documentElement.dataset.platform` from the main process so CSS can adjust.
- `backgroundColor: "#0a0a0a"` on the window and `show: false` until `ready-to-show`, so there is
  never a white flash.
