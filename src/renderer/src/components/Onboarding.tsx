import type { EngineState } from "@shared/types";
import iconUrl from "../icon.png";
import { bridge, engine } from "../lib/engine";
import { Button, Icon, notify } from "./ui";

function Step({ n, done, title, detail, action }: { n: number; done: boolean; title: string; detail: string; action: React.ReactNode }) {
  return (
    <div className="ob-step">
      <span className={done ? "ob-num done" : "ob-num"}>{done ? <Icon name="check" size={12} /> : n}</span>
      <div className="ob-text">
        <div className="strong">{title}</div>
        <div className="hint">{detail}</div>
      </div>
      <div className="ob-action">{action}</div>
    </div>
  );
}

export function Onboarding({ state }: { state: EngineState }) {
  const { system } = state;
  const trusted = system.certStatus === "trusted";
  const capturing = system.captureOn;
  const finish = () => engine.send("updateSettings", { onboarded: true });
  return (
    <div className="modal-backdrop">
      <div className="modal onboarding" role="dialog" aria-modal="true">
        <div className="ob-head">
          <img src={iconUrl} width={48} height={48} alt="" />
          <div>
            <h2>Welcome to Traffy</h2>
            <div className="muted">See every request your computer makes, in two steps.</div>
          </div>
        </div>
        <div className="modal-body">
          <Step
            n={1}
            done={trusted}
            title="Trust the certificate"
            detail="Lets Traffy show HTTPS headers and bodies. Without it you still see every connection, just not inside it."
            action={
              trusted ? (
                <span className="ok-label"><Icon name="check" size={13} /> Trusted</span>
              ) : (
                <Button
                  size="sm"
                  disabled={!!system.busy}
                  onClick={async () => {
                    const r = await bridge.installCert();
                    if (!r.ok) notify(r.message ?? "Couldn't trust the certificate.", "error");
                  }}
                >
                  Install…
                </Button>
              )
            }
          />
          <Step
            n={2}
            done={capturing}
            title="Start capturing"
            detail={
              system.proxySupported
                ? "Routes this computer's HTTP and HTTPS traffic through Traffy. It's switched off automatically when you quit."
                : `Set your HTTP and HTTPS proxy to 127.0.0.1:${state.proxy.port}. ${system.proxyNote ?? ""}`
            }
            action={
              capturing ? (
                <span className="ok-label"><Icon name="check" size={13} /> Capturing</span>
              ) : system.proxySupported ? (
                <Button
                  size="sm"
                  disabled={!!system.busy || !state.proxy.running}
                  onClick={async () => {
                    const r = await bridge.setCapture(true);
                    if (!r.ok && r.message) notify(r.message, "error");
                  }}
                >
                  Start
                </Button>
              ) : null
            }
          />
          <div className="note-box">
            Changed your mind? <strong>Settings → Certificate → Remove</strong> undoes step 1, and <code>Traffy --uninstall</code> removes everything.
          </div>
        </div>
        <div className="modal-foot">
          <span />
          <Button variant="primary" onClick={finish}>{trusted && capturing ? "Done" : "Skip for now"}</Button>
        </div>
      </div>
    </div>
  );
}
