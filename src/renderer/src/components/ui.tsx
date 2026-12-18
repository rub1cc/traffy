// Shared components. Icon, Button, Toggle, Field and Menu follow Lokal's ui.tsx (see DESIGN.md).
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/util";

const paths: Record<string, ReactNode> = {
  play: <path d="M6 4.5v11l9-5.5-9-5.5Z" fill="currentColor" stroke="none" />,
  stop: <rect x="5" y="5" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />,
  restart: <path d="M15.5 10a5.5 5.5 0 1 1-1.6-3.9M15.5 3.5v3h-3" />,
  external: <path d="M11 4h5v5M16 4l-7 7M14 11.5V15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3.5" />,
  plus: <path d="M10 4v12M4 10h12" />,
  minus: <path d="M4 10h12" />,
  edit: <path d="M12.5 4.5l3 3L8 15H5v-3l7.5-7.5Z" />,
  trash: <path d="M4.5 6h11M8 6V4.5h4V6M6 6l.7 9.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8L14 6" />,
  gear: (
    <>
      <circle cx="10" cy="10" r="2.5" />
      <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
    </>
  ),
  folder: <path d="M3 6a1 1 0 0 1 1-1h3.5l1.5 1.5h7a1 1 0 0 1 1 1V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6Z" />,
  shield: <path d="M10 3l6 2.5v4c0 3.5-2.6 6.2-6 7.5-3.4-1.3-6-4-6-7.5v-4L10 3Z" />,
  arrow: <path d="M4 10h12M12 6l4 4-4 4" />,
  chevron: <path d="M8 5l5 5-5 5" />,
  chevronDown: <path d="M5 8l5 5 5-5" />,
  check: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  more: (
    <>
      <circle cx="4.5" cy="10" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="10" cy="10" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="10" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  close: <path d="M5 5l10 10M15 5L5 15" />,
  swap: <path d="M4 7h11M12 4l3 3-3 3M16 13H5M8 10l-3 3 3 3" />,
  transfer: <path d="M7 16V4M4 7l3-3 3 3M13 4v12M10 13l3 3 3-3" />,
  hourglass: <path d="M6 3h8M6 17h8M7 3v2.5L10 9l3-3.5V3M7 17v-2.5L10 11l3 3.5V17" />,
  layers: (
    <>
      <path d="M10 3 3 6.5 10 10l7-3.5L10 3Z" />
      <path d="m3 10 7 3.5 7-3.5" />
      <path d="m3 13.5 7 3.5 7-3.5" />
    </>
  ),
  timer: (
    <>
      <circle cx="10" cy="11" r="6" />
      <path d="M10 8v3l2 1.5M8 2.5h4" />
    </>
  ),
  grid: (
    <>
      <rect x="3.5" y="3.5" width="5" height="5" rx="1" />
      <rect x="11.5" y="3.5" width="5" height="5" rx="1" />
      <rect x="3.5" y="11.5" width="5" height="5" rx="1" />
      <rect x="11.5" y="11.5" width="5" height="5" rx="1" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="9" height="9" rx="1.5" />
      <path d="M13 7V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2" />
    </>
  ),
  refresh: <path d="M4 10a6 6 0 0 1 10.3-4.2L16 7.5M16 4v3.5h-3.5M16 10a6 6 0 0 1-10.3 4.2L4 12.5M4 16v-3.5h3.5" />,
  // Traffy additions, same 20×20 grid and 1.6 stroke.
  search: (
    <>
      <circle cx="9" cy="9" r="5" />
      <path d="M13 13l3.5 3.5" />
    </>
  ),
  filter: <path d="M3.5 5h13M6 10h8M8.5 15h3" />,
  record: <circle cx="10" cy="10" r="4.5" fill="currentColor" stroke="none" />,
  pause: <path d="M7.5 5v10M12.5 5v10" />,
  chart: <path d="M4 16V9M8 16V5M12 16v-5M16 16V7" />,
  list: <path d="M7 5.5h9M7 10h9M7 14.5h9M4 5.5h.01M4 10h.01M4 14.5h.01" />,
  wrench: <path d="M12.5 3.5a4 4 0 0 0-3.8 5.2L3.8 13.6a1.5 1.5 0 0 0 2.1 2.1l4.9-4.9a4 4 0 0 0 5.2-3.8l-2.3 2.3-2.4-.6-.6-2.4 2.3-2.3Z" />,
  globe: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M3.5 10h13M10 3.5c-2 2-2.8 4.2-2.8 6.5s.8 4.5 2.8 6.5c2-2 2.8-4.2 2.8-6.5S12 5.5 10 3.5Z" />
    </>
  ),
  app: <rect x="4" y="4" width="12" height="12" rx="3" />,
  lock: (
    <>
      <rect x="5" y="9" width="10" height="7.5" rx="1.5" />
      <path d="M7 9V7a3 3 0 0 1 6 0v2" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="9" width="10" height="7.5" rx="1.5" />
      <path d="M7 9V7a3 3 0 0 1 5.8-1" />
    </>
  ),
  panelRight: (
    <>
      <rect x="3.5" y="4.5" width="13" height="11" rx="1.5" />
      <path d="M11.5 4.5v11" />
    </>
  ),
  panelBottom: (
    <>
      <rect x="3.5" y="4.5" width="13" height="11" rx="1.5" />
      <path d="M3.5 11h13" />
    </>
  ),
  network: <path d="M3 8a10 10 0 0 1 14 0M5.5 10.8a6.5 6.5 0 0 1 9 0M8 13.5a3 3 0 0 1 4 0M10 16h.01" />,
  // Map Local: a local response laid over the real one.
  override: (
    <>
      <path d="M7.5 7.5V4.5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-3" />
      <rect x="3.5" y="7.5" width="9" height="9" rx="1" />
    </>
  ),
  rewrite: <path d="M4 7h9l-2.5-2.5M16 13H7l2.5 2.5" />,
  breakpoint: <path d="M5 4.5h7.5L16 10l-3.5 5.5H5V4.5Z" />,
  block: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M5.4 14.6l9.2-9.2" />
    </>
  ),
  allow: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M7 10.2l2 2 4-4.4" />
    </>
  ),
  warning: <path d="M10 3.5l7 12.5H3L10 3.5ZM10 8.5v3.5M10 14.2h.01" />,
  info: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M10 9.5v4M10 6.8h.01" />
    </>
  ),
  download: <path d="M10 3.5v9M6 9l4 4 4-4M4 16h12" />,
  upload: <path d="M10 13V4M6 8l4-4 4 4M4 16h12" />,
  bolt: <path d="M11 3L5 11h4.5L9 17l6-8h-4.5L11 3Z" />,
  robot: (
    <>
      <rect x="4" y="7" width="12" height="9" rx="2" />
      <path d="M10 4v3M7.5 11h.01M12.5 11h.01M8 13.8h4" />
    </>
  ),
  key: (
    <>
      <circle cx="7" cy="12" r="3.5" />
      <path d="M9.5 9.5L16 3M13.5 5.5l2 2" />
    </>
  ),
  replay: <path d="M4 10a6 6 0 1 0 1.8-4.3M4 4v3.5h3.5" />,
  eye: (
    <>
      <path d="M2.5 10s2.7-5 7.5-5 7.5 5 7.5 5-2.7 5-7.5 5-7.5-5-7.5-5Z" />
      <circle cx="10" cy="10" r="2" />
    </>
  ),
  eyeOff: <path d="M4 4l12 12M8.2 5.3A7.7 7.7 0 0 1 10 5c4.8 0 7.5 5 7.5 5a12 12 0 0 1-2.1 2.7M12 14.6a7 7 0 0 1-2 .4c-4.8 0-7.5-5-7.5-5a12.6 12.6 0 0 1 3-3.4" />,
  sort: <path d="M7 4v12M4 13l3 3 3-3M13 16V4M10 7l3-3 3 3" />,
  dot: <circle cx="10" cy="10" r="3" fill="currentColor" stroke="none" />,
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16, className }: { name: string; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  icon?: string;
  size?: "sm" | "md";
};

export function Button({ variant = "secondary", icon, size = "md", className, children, ...rest }: ButtonProps) {
  return (
    <button className={cx("btn", `btn-${variant}`, size === "sm" && "btn-sm", !children && "btn-icon", className)} {...rest}>
      {icon && <Icon name={icon} size={size === "sm" ? 14 : 16} />}
      {children}
    </button>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={cx("toggle-row", disabled && "disabled")}>
      <span className="toggle-text">
        <span className="toggle-label">{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </span>
      <Switch checked={checked} disabled={disabled} onChange={onChange} />
    </label>
  );
}

export function Switch({
  checked,
  onChange,
  disabled,
  title,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="switch"
      title={title}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

// ---------- menus ----------

export type MenuItem =
  | {
      label: string;
      icon?: string;
      onSelect?: () => void;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      shortcut?: string;
      submenu?: MenuItem[];
    }
  | "separator"
  | { heading: string };

type Anchor = { top: number; left: number; right: number };

function MenuList({
  items,
  onClose,
  style,
  className,
  autoFocus = true,
  anchor,
}: {
  items: MenuItem[];
  onClose: () => void;
  style?: React.CSSProperties;
  className?: string;
  autoFocus?: boolean;
  /** For a submenu: where its parent item is on screen. It sits beside the parent menu, inside the window. */
  anchor?: Anchor;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<{ index: number; anchor: Anchor } | null>(null);
  const [placed, setPlaced] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor || !root.current) return;
    const { offsetWidth: w, offsetHeight: h } = root.current;
    const overlap = 4;
    // Beside the parent menu: to its right, or to its left when the right side has no room.
    const right = anchor.right - overlap;
    const left = right + w <= window.innerWidth - 8 ? right : Math.max(8, anchor.left - w + overlap);
    // First item level with the parent item, then kept inside the window.
    const top = Math.max(8, Math.min(anchor.top - 5, window.innerHeight - h - 8));
    setPlaced({ top, left });
  }, [anchor]);

  useEffect(() => {
    if (autoFocus) root.current?.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)")?.focus();
  }, [autoFocus]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    e.stopPropagation();
    const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>(":scope > .menu-item:not(:disabled)") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[((e.key === "ArrowDown" ? i + 1 : i - 1) + buttons.length) % buttons.length]?.focus();
  };

  return (
    <div
      className={cx("menu-list", className)}
      role="menu"
      ref={root}
      style={anchor ? { top: placed?.top ?? anchor.top, left: placed?.left ?? anchor.right, visibility: placed ? undefined : "hidden" } : style}
      onKeyDown={onKey}
    >
      {items.map((item, i) => {
        if (item === "separator") return <div key={`sep-${i}`} className="menu-sep" role="separator" />;
        if ("heading" in item) return <div key={`h-${i}`} className="menu-heading">{item.heading}</div>;
        const hasSub = !!item.submenu?.length;
        return (
          <button
            key={`${item.label}-${i}`}
            role="menuitem"
            className={cx("menu-item", item.danger && "danger", hasSub && sub?.index === i && "sub-open")}
            disabled={item.disabled}
            onMouseEnter={(e) => {
              if (!hasSub) return setSub(null);
              if (sub?.index === i) return;
              const item = e.currentTarget.getBoundingClientRect();
              const menu = root.current!.getBoundingClientRect();
              setSub({ index: i, anchor: { top: item.top, left: menu.left, right: menu.right } });
            }}
            onClick={() => {
              if (hasSub) return;
              onClose();
              item.onSelect?.();
            }}
          >
            {item.checked !== undefined ? (
              <span className="menu-check">{item.checked && <Icon name="check" size={13} />}</span>
            ) : item.icon ? (
              <Icon name={item.icon} size={14} />
            ) : (
              <span className="menu-icon-gap" />
            )}
            <span className="menu-label">{item.label}</span>
            {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
            {hasSub && <Icon name="chevron" size={12} className="menu-sub-arrow" />}
          </button>
        );
      })}
      {sub && (() => {
        const item = items[sub.index];
        if (typeof item !== "object" || "heading" in item || !item.submenu) return null;
        return <MenuList items={item.submenu} onClose={onClose} autoFocus={false} className="submenu" anchor={sub.anchor} />;
      })()}
    </div>
  );
}

export function useDismiss(open: boolean, close: () => void, root: React.RefObject<HTMLElement | null>, popup?: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => root.current?.contains(t as Node) || popup?.current?.contains(t as Node);
    const onDown = (e: MouseEvent) => !inside(e.target) && close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    const onBlur = () => close();
    // A popup placed on the page doesn't follow its button, so scrolling elsewhere closes it.
    const onScroll = (e: Event) => popup && !inside(e.target) && close();
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [open, close, root, popup]);
}

/** A button that opens a list of actions below it. "⋯" by default. */
export function Menu({
  items,
  title = "More actions",
  size = "md",
  icon = "more",
  label,
  align = "right",
  className,
}: {
  items: MenuItem[] | (() => MenuItem[]);
  title?: string;
  size?: "sm" | "md";
  icon?: string;
  label?: ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root, popup);
  const list = open ? (typeof items === "function" ? items() : items) : [];

  return (
    <div className={cx("menu", className)} ref={root} onClick={(e) => e.stopPropagation()}>
      <Button
        variant="ghost"
        size={size}
        icon={icon || undefined}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cx(open && "is-open")}
        onClick={() => {
          // The list is placed on the page, not inside the button's container, so a scrolling or
          // clipped parent (a filter panel, a table cell) can't cut it off.
          const rect = root.current!.getBoundingClientRect();
          const n = typeof items === "function" ? 8 : items.length;
          const up = window.innerHeight - rect.bottom < 40 + n * 30 && rect.top > window.innerHeight - rect.bottom;
          setPlace({
            ...(up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
            ...(align === "left" ? { left: rect.left } : { right: window.innerWidth - rect.right }),
          });
          setOpen((v) => !v);
        }}
      >
        {label}
      </Button>
      {open &&
        createPortal(
          <div ref={popup} onClick={(e) => e.stopPropagation()}>
            <MenuList items={list} onClose={close} className="dropdown" style={place} />
          </div>,
          document.body
        )}
    </div>
  );
}

// ---------- context menu (right click) ----------

interface ContextState {
  x: number;
  y: number;
  items: MenuItem[];
}

const ContextCtx = createContext<(e: { clientX: number; clientY: number; preventDefault(): void }, items: MenuItem[]) => void>(() => {});

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<ContextState | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setMenu(null), []);
  useDismiss(!!menu, close, root);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu) return setPos(null);
    const el = root.current?.firstElementChild as HTMLElement | null;
    const w = el?.offsetWidth ?? 220;
    const h = el?.offsetHeight ?? 300;
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - w - 8)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - h - 8)),
    });
  }, [menu]);

  const open = useCallback((e: { clientX: number; clientY: number; preventDefault(): void }, items: MenuItem[]) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);

  return (
    <ContextCtx.Provider value={open}>
      {children}
      {menu &&
        createPortal(
          <div
            ref={root}
            className="context-menu"
            style={{ left: pos?.left ?? menu.x, top: pos?.top ?? menu.y, visibility: pos ? "visible" : "hidden" }}
          >
            <MenuList items={menu.items} onClose={close} />
          </div>,
          document.body
        )}
    </ContextCtx.Provider>
  );
}

export const useContextMenu = () => useContext(ContextCtx);

// ---------- small pieces ----------

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = "md",
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div className={cx("segmented", size === "sm" && "segmented-sm")} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          title={o.title}
          className={cx("segment", o.value === value && "active")}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  className,
}: {
  title: ReactNode;
  onClose?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={cx("modal", className)} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2>{title}</h2>
          {onClose && <Button variant="ghost" size="sm" icon="close" title="Close" onClick={onClose} />}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={22} />
      <div className="empty-title">{title}</div>
      {children && <div className="empty-text">{children}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

// ---------- toasts ----------

export type ToastKind = "info" | "error" | "warning";
interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

let pushToast: (kind: ToastKind, text: string) => void = () => {};

/** Show a short message in the corner. */
export function notify(text: string, kind: ToastKind = "info"): void {
  pushToast(kind, text);
}

export function Toasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  useEffect(() => {
    let next = 1;
    pushToast = (kind, text) => {
      const id = next++;
      setToasts((t) => [...t.filter((x) => x.text !== text), { id, kind, text }].slice(-4));
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 8000 : 4000);
    };
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx("toast", `toast-${t.kind}`)}>
          <span>{t.text}</span>
          <button className="toast-close" title="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
