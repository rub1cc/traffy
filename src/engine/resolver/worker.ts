// Resolver worker thread: owns the platform scanner so FFI calls and /proc walks never block the proxy.
import { parentPort } from "node:worker_threads";
import { ResolverCore } from "./core";

const core = new ResolverCore();

parentPort?.on("message", async (msg: { id: number; ports: number[]; proxyPort: number }) => {
  const results = await core.lookup(msg.ports, msg.proxyPort);
  parentPort?.postMessage({ id: msg.id, results });
});
