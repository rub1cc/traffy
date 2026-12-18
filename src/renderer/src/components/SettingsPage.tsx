// Settings: General, Certificate and Agents.
import { useEffect, useState, type ReactNode } from "react";
import type { AgentLogEntry, AgentPermission, EngineState, Settings } from "@shared/types";
import { clock } from "@shared/format";
import { SETTINGS_TABS, type SettingsPageProps, type SettingsTab } from "../lib/nav";
import { bridge, engine } from "../lib/engine";
import { cx } from "../lib/util";
import { Button, Field, Icon, Toggle, notify } from "./ui";
import { CertificateCard, PageTabs, Section, Seg, Snippet } from "./ToolsPage";

const LEDES: Record<SettingsTab, string> = {
  general: "How Traffy's proxy runs on this computer.",
  certificate: "Trust the Traffy certificate to see HTTPS headers and bodies.",
  agents: "Let AI agents such as Claude Code and Codex read and change your captured traffic over MCP.",
};

const update = (patch: Partial<Settings>) => engine.send("updateSettings", patch);

export function SettingsPage({ state, tab, onNavigate }: SettingsPageProps) {
  const info = SETTINGS_TABS.find((t) => t.tab === tab) ?? SETTINGS_TABS[0];

  // The certificate's trust can change outside Traffy; check again when the tab opens.
  useEffect(() => {
    if (tab === "certificate") void bridge.refreshSystem().catch(() => {});
  }, [tab]);

  return (
    <div className="page settings-page">
      <PageTabs tabs={SETTINGS_TABS} value={tab} onChange={(t) => onNavigate({ kind: "settings", tab: t })} />
      <div className="page-head">
        <div>
          <h1>{info.label}</h1>
          <p className="lede">{LEDES[tab]}</p>
        </div>
      </div>
      {tab === "general" && <GeneralSettings state={state} onNavigate={onNavigate} />}
      {tab === "certificate" && <CertificateSettings state={state} />}
      {tab === "agents" && <AgentsSettings state={state} />}
    </div>
  );
}

// ---------- shared ----------

/** Port input applied on Enter, blur or Apply; only 1024–65535. */
function PortField({ label, value, onApply, hint }: { label: string; value: number; onApply: (p: number) => void; hint?: ReactNode }) {
  const [text, setText] = useState(String(value));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setText(String(value));
    setError(null);
  }, [value]);

  const apply = () => {
    const s = text.trim();
    const p = Number(s);
    if (!/^\d+$/.test(s) || p < 1024 || p > 65535) {
      setError("Use a port between 1024 and 65535.");
      return;
    }
    setError(null);
    if (p !== value) onApply(p);
  };

  return (
    <Field label={label} hint={hint} error={error}>
      <div className="input-group settings-port-group">
        <input
          className="tools-mono settings-port"
          inputMode="numeric"
          spellCheck={false}
          value={text}
          aria-invalid={!!error}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onBlur={apply}
          onKeyDown={(e) => {
            if (e.key === "Enter") apply();
            if (e.key === "Escape") {
              setText(String(value));
              setError(null);
            }
          }}
        />
        <Button disabled={text.trim() === String(value)} onMouseDown={(e) => e.preventDefault()} onClick={apply}>
          Apply
        </Button>
      </div>
    </Field>
  );
}

function revealLabel(platform: string): string {
  return platform === "darwin" ? "Show in Finder" : platform === "win32" ? "Show in Explorer" : "Show in Folder";
}

// ---------- General ----------

function GeneralSettings({ state, onNavigate }: { state: EngineState; onNavigate: SettingsPageProps["onNavigate"] }) {
  const s = state.settings;
  const proxy = state.proxy;
  const [retrying, setRetrying] = useState(false);
  const url = `http://127.0.0.1:${s.port}`;
  const windows = bridge.platform === "win32";
  const cmd = windows
    ? `$env:HTTP_PROXY="${url}"; $env:HTTPS_PROXY="${url}"`
    : `export http_proxy=${url} https_proxy=${url}`;

  const retry = async () => {
    setRetrying(true);
    try {
      const r = await engine.call("restartProxy");
      if (!r.ok) notify(r.message ?? "Traffy's proxy still isn't running.", "error");
    } catch (e) {
      notify((e as Error).message, "error");
    } finally {
      setRetrying(false);
    }
  };

  return (
    <>
      <Section title="Proxy">
        <PortField
          label="Port"
          value={s.port}
          onApply={(p) => update({ port: p })}
          hint="Traffy listens on 127.0.0.1 only. Changing the port restarts the proxy."
        />
        {proxy.running ? (
          <div className="status-line settings-status">
            <span className="dot dot-running" />
            <span className="muted">
              Listening on <code>127.0.0.1:{proxy.port}</code>
            </span>
          </div>
        ) : (
          <div className="banner banner-error tools-banner">
            <Icon name="warning" />
            <span className="banner-text">
              <strong>The proxy isn't running.</strong> {proxy.error ?? `Port ${proxy.port} couldn't be opened.`}
            </span>
            <Button size="sm" disabled={retrying} onClick={() => void retry()}>
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          </div>
        )}
        {state.system.proxyNote && (
          <div className="banner banner-warn tools-banner">
            <Icon name="info" />
            <span className="banner-text">{state.system.proxyNote}</span>
          </div>
        )}
        <Toggle
          label="Resume capturing when Traffy opens"
          hint="If capture was on when you quit, it turns back on at launch. Traffy always turns the system proxy off when it quits."
          checked={s.captureOnLaunch}
          onChange={(v) => update({ captureOnLaunch: v })}
        />
      </Section>

      <Section
        title="Command-line tools"
        hint={
          <>
            curl, node, python and most CLIs ignore the system proxy. Run this in a terminal to capture them. Some tools also
            need the certificate (see{" "}
            <button className="link" onClick={() => onNavigate({ kind: "settings", tab: "certificate" })}>
              Certificate
            </button>
            ).
          </>
        }
      >
        <Snippet title={windows ? "PowerShell" : "Terminal"} text={cmd} />
      </Section>
    </>
  );
}

// ---------- Certificate ----------

function CertificateSettings({ state }: { state: EngineState }) {
  const busy = state.system.busy === "trust";
  const platform = state.system.platform;
  const [confirmNew, setConfirmNew] = useState(false);
  const { path, sha1, expires } = state.ca;
  const windows = platform === "win32";
  const exe = state.system.exePath;
  const q = (s: string) => (windows ? `"${s}"` : shellQuote(s));
  const envLines = windows
    ? `$env:NODE_EXTRA_CA_CERTS="${path}"\n$env:SSL_CERT_FILE="${path}"\n$env:REQUESTS_CA_BUNDLE="${path}"`
    : `export NODE_EXTRA_CA_CERTS=${shellQuote(path)}\nexport SSL_CERT_FILE=${shellQuote(path)}\nexport REQUESTS_CA_BUNDLE=${shellQuote(path)}`;

  const regenerate = async () => {
    setConfirmNew(false);
    try {
      const r = await bridge.regenerateCert();
      if (r.message) notify(r.message, r.ok ? "info" : "error");
    } catch (e) {
      notify((e as Error).message, "error");
    }
  };

  return (
    <>
      <CertificateCard state={state} />

      <Section title="Details">
        <dl className="settings-kv">
          <dt>Name</dt>
          <dd>Traffy Root CA</dd>
          <dt>Expires</dt>
          <dd>{expires ? new Date(expires).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—"}</dd>
          <dt>SHA-1</dt>
          <dd className="mono settings-wrap">{sha1 || "—"}</dd>
          <dt>File</dt>
          <dd className="mono settings-wrap">{path || "—"}</dd>
        </dl>
        <div className="settings-actions">
          <Button icon="folder" disabled={!path} onClick={() => void bridge.revealPath(path)}>
            {revealLabel(platform)}
          </Button>
          <Button disabled={busy} onClick={() => setConfirmNew(true)}>
            Generate new certificate…
          </Button>
        </div>
        {confirmNew && (
          <div className="confirm-box">
            <p>
              Create a new Traffy certificate? The current one is removed from this computer, and anything that trusts it
              (browsers, devices, command-line tools) stops accepting Traffy until you install the new one.
            </p>
            <div className="confirm-actions">
              <Button size="sm" onClick={() => setConfirmNew(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void regenerate()}>
                Generate
              </Button>
            </div>
          </div>
        )}
      </Section>

      <Section
        title="Trusting it elsewhere"
        hint="Use the file above. If you generate a new certificate, import the new file again."
      >
        <ul className="settings-notes">
          <li>
            <strong>Firefox</strong> keeps its own list: Settings → Privacy &amp; Security → Certificates → View Certificates →
            Authorities → Import, then tick “Trust this CA to identify websites”.
          </li>
          <li>
            <strong>Other computers and phones</strong>: copy the file over and import it as a trusted root certificate. On iOS,
            also turn on full trust in Settings → General → About → Certificate Trust Settings.
          </li>
          <li>
            <strong>Command-line tools</strong> often use their own certificate bundle. Point them at the file:
          </li>
        </ul>
        <Snippet text={envLines} />
      </Section>

      <Section title="Uninstall">
        <p className="muted settings-text">
          From a terminal: <code>--remove-cert</code> removes the certificate; <code>--uninstall</code> also turns off the proxy
          and deletes all of Traffy's data.
        </p>
        <Snippet text={`${q(exe)} --remove-cert\n${q(exe)} --uninstall`} />
      </Section>
    </>
  );
}

function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

// ---------- Agents ----------

const PERMISSIONS: { id: AgentPermission; title: string; detail: string }[] = [
  { id: "read", title: "Read traffic", detail: "List and inspect captured requests, apps and domains; export cURL and HAR." },
  {
    id: "replay",
    title: "Wait for and replay requests",
    detail: "Wait for a matching request to arrive; resend a captured request, optionally changed.",
  },
  { id: "rules", title: "Edit rules", detail: "Create, change and delete Map Local, Rewrite and Breakpoint rules." },
  {
    id: "control",
    title: "Capture and network throttling",
    detail: "Turn capture on or off, clear the list, simulate slow networks.",
  },
  { id: "breakpoints", title: "Resolve paused requests", detail: "Edit and continue or abort requests paused at a breakpoint." },
];

type AgentClient = "claude" | "codex" | "other";
const TOKEN = "{{TOKEN}}";

function masked(t: string): string {
  return t.length > 12 ? t.slice(0, 8) + "•".repeat(16) : "•".repeat(8);
}

/** Quotes an argument for the user's shell: POSIX single quotes, or double quotes on Windows. */
function argQuote(s: string, windows: boolean): string {
  if (/^[\w@%+=:,./\\-]+$/.test(s)) return s;
  return windows ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** TOML key: bare when possible. */
const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));

interface SnippetSpec {
  title: string;
  text: string;
  note?: string;
}

function agentSnippets(client: AgentClient, state: EngineState, windows: boolean): SnippetSpec[] {
  const sys = state.system;
  const [command, ...args] = sys.bridgeCommand.length ? sys.bridgeCommand : [sys.exePath, "--mcp"];
  const env = Object.entries(sys.bridgeEnv);
  const endpoint = state.agent.endpoint;
  switch (client) {
    case "claude": {
      const envFlags = env.map(([k, v]) => ` --env ${argQuote(`${k}=${v}`, windows)}`).join("");
      const cmd = [command, ...args].map((a) => argQuote(a, windows)).join(" ");
      return [
        {
          title: "Run in a terminal",
          text: `claude mcp add --scope user traffy${envFlags} -- ${cmd}`,
          note: "Available in every project. Remove with: claude mcp remove --scope user traffy",
        },
        {
          title: "Or connect over HTTP (Traffy must be open)",
          text: `claude mcp add --scope user --transport http traffy ${endpoint} --header "Authorization: Bearer ${TOKEN}"`,
        },
      ];
    }
    case "codex": {
      const lines = [
        "[mcp_servers.traffy]",
        `command = ${JSON.stringify(command)}`,
        `args = [${args.map((a) => JSON.stringify(a)).join(", ")}]`,
      ];
      if (env.length) lines.push(`env = { ${env.map(([k, v]) => `${tomlKey(k)} = ${JSON.stringify(v)}`).join(", ")} }`);
      return [{ title: `Add to ${windows ? "%USERPROFILE%\\.codex\\config.toml" : "~/.codex/config.toml"}`, text: lines.join("\n") }];
    }
    case "other": {
      const server: Record<string, unknown> = { command, args };
      if (env.length) server.env = Object.fromEntries(env);
      return [
        {
          title: "Command (stdio), in the usual mcpServers JSON",
          text: JSON.stringify({ mcpServers: { traffy: server } }, null, 2),
        },
        {
          title: "Streamable HTTP (Traffy must be open)",
          text: `URL:    ${endpoint}\nHeader: Authorization: Bearer ${TOKEN}`,
        },
      ];
    }
  }
}

function AgentsSettings({ state }: { state: EngineState }) {
  const s = state.settings;
  const agent = state.agent;
  const [client, setClient] = useState<AgentClient>("claude");
  const [reveal, setReveal] = useState(false);
  const [confirmToken, setConfirmToken] = useState(false);
  const windows = state.system.platform === "win32";
  const token = agent.token;
  const shown = reveal ? token : masked(token);
  const snippets = agentSnippets(client, state, windows);

  return (
    <>
      <Section hint="Only 127.0.0.1 is used, and every request needs the access token below.">
        <Toggle
          label="Allow AI agents to connect"
          hint="Agents such as Claude Code and Codex use MCP to read your captured traffic and, if allowed below, change it."
          checked={s.mcpEnabled}
          onChange={(v) => update({ mcpEnabled: v })}
        />
        {s.mcpEnabled && (
          <div className="status-line settings-status">
            <span className={cx("dot", agent.running ? "dot-running" : "dot-crashed")} />
            {agent.running ? (
              <span className="muted">
                Listening on <code>{agent.endpoint}</code>
              </span>
            ) : (
              <span className="settings-error">{agent.error ?? "Not running"}</span>
            )}
          </div>
        )}
        <PortField label="Port" value={s.mcpPort} onApply={(p) => update({ mcpPort: p })} />
      </Section>

      <Section title="Agents may">
        {PERMISSIONS.map((p) => (
          <Toggle
            key={p.id}
            label={p.title}
            hint={p.detail}
            checked={s.mcpAllow[p.id] !== false}
            onChange={(v) => update({ mcpAllow: { ...s.mcpAllow, [p.id]: v } })}
          />
        ))}
        <Toggle
          label="Show secret values"
          hint="Authorization, Cookie and API-key headers, and token-like query values. When off, agents see ‹hidden› (replays still send the real values)."
          checked={s.mcpShowSecrets}
          onChange={(v) => update({ mcpShowSecrets: v })}
        />
      </Section>

      <Section
        title="Connect an agent"
        className={cx(!s.mcpEnabled && "settings-dimmed")}
        hint={
          s.mcpEnabled
            ? "The command form starts Traffy in the background when an agent needs it. If you move Traffy, set the agent up again."
            : "Turn on “Allow AI agents to connect” first."
        }
      >
        <div className="settings-agent-body" inert={!s.mcpEnabled}>
          <Seg
            value={client}
            options={[
              { value: "claude", label: "Claude Code" },
              { value: "codex", label: "Codex" },
              { value: "other", label: "Other" },
            ]}
            onChange={setClient}
          />
          {snippets.map((sn) => (
            <Snippet
              key={sn.title}
              title={sn.title}
              text={sn.text.split(TOKEN).join(shown)}
              copyText={sn.text.split(TOKEN).join(token)}
              note={sn.note}
            />
          ))}
          <div className="settings-token">
            <span className="field-label">Access token</span>
            <span className="mono settings-token-value">{token ? shown : "—"}</span>
            <Button
              variant="ghost"
              size="sm"
              icon={reveal ? "eyeOff" : "eye"}
              title={reveal ? "Hide" : "Show"}
              disabled={!token}
              onClick={() => setReveal((v) => !v)}
            />
            <Button
              size="sm"
              icon="copy"
              disabled={!token}
              onClick={() => {
                bridge.copy(token);
                notify("Access token copied.");
              }}
            >
              Copy
            </Button>
            <Button size="sm" disabled={!token} onClick={() => setConfirmToken(true)}>
              Regenerate…
            </Button>
          </div>
          {confirmToken && (
            <div className="confirm-box">
              <p>
                <strong>Regenerate the access token?</strong> Agents set up over HTTP stop working until you give them the new
                token. The command form picks it up automatically.
              </p>
              <div className="confirm-actions">
                <Button size="sm" onClick={() => setConfirmToken(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setConfirmToken(false);
                    engine.call("regenerateAgentToken").catch((e: Error) => notify(e.message, "error"));
                  }}
                >
                  Regenerate
                </Button>
              </div>
            </div>
          )}
        </div>
      </Section>

      <Section
        title={
          <>
            Activity
            {agent.active.length > 0 && <span className="settings-active"> · active: {agent.active.join(", ")}</span>}
          </>
        }
        actions={
          <Button
            variant="ghost"
            size="sm"
            disabled={agent.log.length === 0}
            onClick={() => engine.call("clearAgentLog").catch((e: Error) => notify(e.message, "error"))}
          >
            Clear
          </Button>
        }
      >
        {agent.log.length === 0 ? (
          <p className="muted tools-none">No agent activity yet.</p>
        ) : (
          <ul className="agent-log">
            {agent.log.slice(0, 100).map((e) => (
              <ActivityRow key={e.id} entry={e} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function ActivityRow({ entry }: { entry: AgentLogEntry }) {
  return (
    <li className="agent-log-row">
      <span className={cx("agent-log-icon", entry.ok ? "ok" : "bad")}>
        <Icon name={entry.ok ? "check" : "warning"} size={12} />
      </span>
      <span className="agent-log-time mono">{clock(entry.date, false)}</span>
      <span className="agent-log-text">
        <span className="agent-log-title">
          {entry.agent} · {entry.tool}
        </span>
        {entry.detail && <span className="agent-log-detail">{entry.detail}</span>}
      </span>
    </li>
  );
}
