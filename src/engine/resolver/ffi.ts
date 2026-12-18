import { createRequire } from "node:module";

/** koffi, or null when its native module can't load (the scanners then use command-line tools). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function loadKoffi(): any | null {
  try {
    const req = typeof require === "function" ? require : createRequire(import.meta.url);
    return req("koffi");
  } catch {
    return null;
  }
}
