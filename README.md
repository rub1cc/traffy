# Traffy

**See and change the HTTP/HTTPS traffic of every app on your computer.** Free, open source, and runs on macOS,
Windows and Linux.

[![Traffy demo: see live traffic per app, answer a request with Map Local, change a live response with a breakpoint](docs/traffy-demo.gif)](docs/traffy-demo.mp4)

<p align="center"><a href="docs/traffy-demo.mp4">▶ Watch the 52-second demo with sound</a></p>

Traffy sits between your apps and the internet as a local proxy. Every request shows up live, grouped by the
app that made it, and you can answer it with your own data, edit it mid-flight, or slow it down.

- **Watch** every request, grouped by app and by domain, with headers and pretty-printed bodies.
- **Decrypt HTTPS** with a certificate that only lives on your computer.
- **Map Local**: answer a request with your own file or text instead of the real server.
- **Rewrite**: change headers, bodies and status codes on the fly.
- **Breakpoints**: pause a request or response, edit it, then let it continue.
- **Block List & Allow List**: hide noise, block hosts or apps, or show only what you care about.
- **Network conditions**: try your app on 3G, Edge or a custom slow connection.
- **Replay**, **HAR export**, and an **Overview** with charts.
- **Copy** any request as cURL, PowerShell or fetch (browser or Node.js), or copy its headers, body or HAR.
  Select several requests to copy them all at once.
- **AI agents (MCP)**: let coding agents read and mock traffic, only if you allow it.

## Run it locally

You need **[Node.js](https://nodejs.org) 22 or newer** and **[Git](https://git-scm.com)**. Check with `node -v`.

```sh
git clone https://github.com/rub1cc/traffy.git
cd traffy
npm install
npm run dev
```

The Traffy window opens. The first time, a short setup asks you to:

1. **Trust the certificate**, so Traffy can show HTTPS traffic. Your computer asks you to confirm.
   You can skip this and still see plain HTTP, plus which HTTPS hosts your apps talk to.
2. **Start capture**, which points your computer's proxy settings at Traffy (`127.0.0.1:9090`).
   Click **Capturing** in the toolbar to pause; Traffy also turns the proxy off when it quits.

Open any website or app and its requests appear in the list.

### Try it without touching your system settings

Run Traffy without changing your proxy settings, and send it traffic from a terminal instead:

```sh
TRAFFY_NO_SYSTEM_PROXY=1 npm run dev
# in another terminal:
curl -x http://127.0.0.1:9090 http://example.com
```

On Windows (PowerShell), use `$env:TRAFFY_NO_SYSTEM_PROXY=1; npm run dev` and `curl.exe -x http://127.0.0.1:9090 http://example.com`.

## Build the app

Build on the system you want the app for:

| System | Command | You get, in `dist/` |
|---|---|---|
| macOS | `npm run dist:mac` | `.dmg` installers for Apple silicon and Intel |
| Windows | `npm run dist:win` | an `.exe` installer |
| Linux | `npm run dist:linux` | an `.AppImage` and a `.deb` |

The builds aren't signed with a developer certificate. An app you build yourself opens normally on that computer,
but if you copy it to another one, that system may warn the first time:

- **macOS**: right-click Traffy in Applications → **Open** → **Open**. If macOS says the app is damaged, run
  `xattr -cr /Applications/Traffy.app`. To skip the installer and just get the app, use `npm run app:mac`;
  it makes `dist/mac-arm64/Traffy.app` (or `dist/mac/` on Intel).
- **Windows**: on the SmartScreen prompt, click **More info** → **Run anyway**.
- **Linux**: make the AppImage executable with `chmod +x Traffy-*.AppImage`, or install the `.deb` with
  `sudo apt install ./traffy_*.deb`.

## Common questions

**My terminal tools don't show up.** Command-line tools usually ignore the system proxy. Point them at Traffy:

```sh
export http_proxy=http://127.0.0.1:9090 https_proxy=http://127.0.0.1:9090
```

Node.js also needs to trust the certificate: `NODE_EXTRA_CA_CERTS=<data folder>/traffy-ca.pem`
(**Settings → Certificate** shows the exact line).

**My internet stopped working after a crash.** Traffy turns the proxy off when it quits or crashes, but if it
didn't, run the app with `--proxy-off` (see [Removing Traffy](#removing-the-certificate--uninstalling)).

**An app shows as "Unknown app".** Very short-lived command-line processes can exit before Traffy identifies them.
Long-running apps and browsers are named correctly.

**Firefox shows certificate errors.** Firefox has its own certificate store; import `traffy-ca.pem` there.

**Linux (not GNOME).** Traffy can only set the proxy automatically on GNOME. Elsewhere, set your HTTP and HTTPS proxy
to `127.0.0.1:9090` by hand.

## Using Traffy

### Layout

- **Overview** (top of the sidebar, ⌘0 / Ctrl+0): click an app or domain to jump to its requests. Use the **Add chart** card to add Response times, Errors by domain, Largest responses, Slowest requests or HTTPS decryption, and right-click any chart to remove it or to reset to the default charts. Clicking a largest response opens that request.
- **Request details** sit on the right or at the bottom: use the two panel buttons at the top right of the toolbar
  (⌥⌘] / ⌥⌘[). Clicking the active one hides the panel. Drag the divider to resize; the size is remembered.
- Columns can be resized, reordered by dragging, and shown or hidden from the header's right-click menu.
- The request URL shows the host in bold and query parameter names in colour.
- The toolbar shows whether Traffy is capturing, paused or stopped, and the address it listens on.
- The bar under the list turns the Block List and Allow List on or off; click a name to edit its rules.

### Filtering

- Chips above the list filter by type (JSON, HTML, JS, CSS, Images, Media, WebSocket, Encrypted), Errors and Modified.
  A chip is a shortcut for a `Type · Equals · <chip>` row in the filter bar, so it combines with other filter rows; All removes it.
- **Search** (next to the chips) matches URL, method, status and app; Esc clears it.
- **Filters** (or ⇧⌘F) opens rule rows: *field · operator · value*. Fields: URL, host, path,
  query string, request/response headers and bodies (decompressed), method, status (numbers or patterns like `4xx`),
  content type, app, duration, body sizes. Operators: contains, doesn't contain, equals, starts/ends with, regex,
  and =, ≠, >, ≥, <, ≤ for numbers. Combine rows with *all* or *any*; ⌘↩ adds a row, Esc hides the bar.
  **Save…** keeps a filter under a name in the **Saved** menu.

### Block List & Allow List (Tools)

Each rule matches a URL pattern (wildcard or regex, any or one method), an app (name or bundle id), or both.

- **Block List** actions:
  - **Hide**: the request goes through but isn't listed (good for noisy telemetry).
  - **Block & Hide**: Traffy answers 403 and doesn't list it.
  - **Block & Show**: Traffy answers 403 and lists it with a red Blocked tag.
  Host-wide patterns such as `example.com/*` also refuse encrypted connections, even without decryption.
- **Allow List**: when on, only matching traffic is listed and decrypted. HTTPS that no allow rule could match
  passes through as an untouched encrypted tunnel, so apps that reject Traffy's certificate keep working.
  (A URL rule is judged by its host part before decrypting; regex rules always decrypt.)
- Right-click a request → **Hide or Block** to create a rule for its host or app in one click.
- Rules that name an app make a new connection wait up to 0.4 s for Traffy to identify the app.
  Very short-lived command-line processes may exit before they can be identified.

### AI agents (MCP)

Traffy can be used by coding agents (Claude Code, Codex, anything that speaks MCP) to read your traffic and,
if you allow it, mock, rewrite, pause, replay and throttle it.

1. **Settings → Agents → Allow AI agents to connect** (off by default).
2. Copy the setup for your agent from the same pane. Either form works:
   - **Command** (starts Traffy in the background when needed), using the exact command shown in Settings.
   - **Streamable HTTP**: `http://127.0.0.1:9091/mcp` with header `Authorization: Bearer <token>`.

Safety:
- Listens on 127.0.0.1 only; every request needs the access token (stored in the data folder's `agent-token`,
  readable only by you). Browser pages from other origins are refused.
- Each group of tools has its own switch: read traffic, wait & replay, edit rules, capture & throttling, resolve paused requests.
  Disabled tools tell the agent which switch to ask for.
- `Authorization`, `Cookie`, `Set-Cookie`, API-key and token-like headers and query values show to agents as `‹hidden›`
  unless you turn on **Show secret values**. Replays and edited paused requests still send the real values.
- Tool results label headers and bodies as untrusted network data.
- Settings → Agents shows which agent called which tool; the sidebar shows when an agent is connected.

Tools: `get_status`, `list_traffic`, `get_request`, `list_apps`, `list_domains`, `export_curl`, `export_har`,
`wait_for_request`, `replay_request`, `list_rules`, `create_map_local`, `create_rewrite`, `create_breakpoint`,
`update_rule`, `delete_rule`, `set_rule_kinds`, `set_capture`, `clear_traffic`,
`set_network_condition`, `list_paused`, `resolve_paused`.

### Notes

- Command-line tools ignore the system proxy: `export http_proxy=http://127.0.0.1:9090 https_proxy=http://127.0.0.1:9090`.
  Node also needs `NODE_EXTRA_CA_CERTS=<data folder>/traffy-ca.pem` (Settings → Certificate has the exact line).
- Firefox uses its own certificate store.
- Decrypted traffic is spoken as HTTP/1.1; clients that require HTTP/2 only fall back to a tunnel.
- The data folder holds the CA key, `settings.json` and `rules.json`:
  `~/Library/Application Support/Traffy` (macOS), `%APPDATA%\Traffy` (Windows), `~/.config/Traffy` (Linux).
  Set `TRAFFY_DATA_DIR` to use another one, and `TRAFFY_NO_SYSTEM_PROXY=1` to never touch the system proxy
  (`TRAFFY_NO_SYSTEM_PROXY=dry-run` also lets Start capture switch on, without changing anything).

## Removing the certificate / uninstalling

- **Settings → Certificate → Remove certificate…** deletes Traffy's certificate *and* its trust setting.
- From a terminal (works even if the app won't open):

```sh
Traffy --status        # certificate + proxy state
Traffy --remove-cert   # remove certificate + trust
Traffy --proxy-off     # turn the system proxy off
Traffy --uninstall     # all of the above + delete data
```

On macOS the executable is `Traffy.app/Contents/MacOS/Traffy`. Traffy always turns the system proxy off when it
quits or crashes. If your internet stops working after a crash, run `--proxy-off`.

## Development

```sh
npm run dev         # run with hot reload
npm test            # proxy, certificate, rules and MCP tests
npm run typecheck
npm run build       # compile into out/ without packaging
```

The app is Electron + React + TypeScript, built with electron-vite. Its design language is shared with Lokal and
written down in [`DESIGN.md`](DESIGN.md).

### Architecture and performance

Three processes, so neither the proxy nor the UI can stall the other:

| Process | Does | Never does |
|---|---|---|
| **Engine** (utility process, `src/engine`) | proxy, TLS, rules, flow store, filtering, sorting, MCP server | touch the DOM or Electron APIs |
| **Resolver** (worker thread in the engine) | maps a connection to its app (libproc via FFI on macOS, `GetExtendedTcpTable` on Windows, `/proc` on Linux) | block the proxy |
| **Main** (`src/main`) | windows, menus, system proxy, certificate trust, dialogs | see traffic |
| **Renderer** (`src/renderer`) | draw | hold the traffic list |

- The renderer talks to the engine directly over a `MessagePort`; main isn't in the data path.
- The engine filters and sorts, and pushes only the ~100 rows around the visible range, at most every 150 ms.
  The table keeps about 35 rows in the DOM whatever the list size.
- The selected request's detail is pushed separately (throttled while it's still streaming); bodies
  are decoded in the engine and capped for display.
- Bodies stream through unless a rewrite or breakpoint needs them whole; up to 20 MB each is kept, with
  a 768 MB total budget and a 25k-request cap (oldest trimmed first).

Measured on an M-series Mac with 20,000 requests through the proxy: about 8,000 requests/s with no
failures, the UI at a steady 60 fps (worst frame 18 ms), jumping to row 12,000 in about 60 ms, and a
search over all 20k in about 160 ms.

### Platforms

| | macOS | Windows | Linux |
|---|---|---|---|
| System proxy | `networksetup` (admin prompt if needed) | per-user WinINet settings | GNOME `gsettings`; elsewhere set it by hand |
| Trust certificate | login keychain | current user's Root store | system anchors + NSS (Chrome) |
| App names and icons | yes | yes | yes (process name) |

Traffy turns the system proxy off when it quits or crashes. `TRAFFY_NO_SYSTEM_PROXY=1` disables all
system proxy changes, and `TRAFFY_DATA_DIR=<dir>` uses another data folder (handy for testing).

### Icons

`npm run icons` renders `resources/icon.png` (the app icon) and the renderer's `icon.png` / `logo.png` from
`assets/logo-source.png`, with the same tile as Lokal's icon. electron-builder makes `.icns` and `.ico` from it.

### Demo video

`npm run demo` re-records [`docs/traffy-demo.mp4`](docs/traffy-demo.mp4) from the real app. It builds the app,
records it (`demo/record.mjs`), then mixes and encodes the result (`demo/compose.mjs`) into `demo/out/`, which git ignores.
The recording takes about a minute and puts an app window on screen. You need `ffmpeg` on your `PATH`; on macOS the
sample apps also use `iconutil`, which ships with the system.

- **Nothing of yours is used.** The app runs with its own data folder (`demo/.cache/data`, wiped each run), proxy port
  9290, agent port 9291 and DevTools port 9334. It runs with `TRAFFY_NO_SYSTEM_PROXY=dry-run`, so Start capture never
  touches the system proxy. The traffic comes from two sample apps, `Acme Store` and `Acme Worker`
  (`demo/sample/client.mjs`, run on copies of Node), talking to a sample server on port 8787
  (`demo/sample/server.mjs`) under made-up `*.acme.localhost` hosts. If a port is taken, the recorder stops and says so.
- **The recorder drives the real UI** through the Chrome DevTools Protocol, with real mouse and key events. The cursor,
  click ripples, title cards and window buttons are drawn on top by `demo/lib/overlay.js`. Frames are captured at
  1920×1080 with timestamps. `demo/out/timeline.json` logs each scene's start, every click, and when each sound plays.
- **Audio** lives in `demo/assets/`: `voice.mp3` (all seven lines in one take), `music.mp3`, `click.mp3`, `whoosh.mp3`
  and `chime.mp3`. The voiceover is split into lines at its pauses with `silencedetect` and normalised to −16 LUFS.
  The music sits about 10 dB under the voice and is ducked further while the voice plays. The composer refuses to run if
  a line is silent or a scene is shorter than its line. It writes the measured loudness to `demo/out/report.json`.
- **To publish a new take**, copy `demo/out/traffy-demo.mp4` to `docs/`, then remake the GIF:
  `ffmpeg -i docs/traffy-demo.mp4 -vf "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" docs/traffy-demo.gif`
- After changing only the mix, `npm run demo:compose` rebuilds the video from the last recording.
- If a scene fails, `DEMO_KEEP=1 node demo/record.mjs` leaves the app running for inspection on DevTools port 9334.

## License

MIT. See [LICENSE](LICENSE).
