import { useCallback, useState } from "react";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/** UI preferences (layout, columns) live in localStorage; everything else lives in the engine. */
export function usePref<T>(key: string, initial: T): [T, (v: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`traffy.${key}`);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T | ((old: T) => T)) =>
      setValue((old) => {
        const next = typeof v === "function" ? (v as (o: T) => T)(old) : v;
        try {
          localStorage.setItem(`traffy.${key}`, JSON.stringify(next));
        } catch {
          /* storage full */
        }
        return next;
      }),
    [key]
  );
  return [value, set];
}

export const isMac = window.traffy?.platform === "darwin";
export const mod = isMac ? "⌘" : "Ctrl+";

/** ⌘ on macOS, Ctrl elsewhere. */
export const cmdKey = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);

const text = new TextDecoder("utf-8", { fatal: true });
export function utf8(bytes: Uint8Array): string | null {
  if (!bytes.length) return "";
  try {
    return text.decode(bytes);
  } catch {
    return null;
  }
}
