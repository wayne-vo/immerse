import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, Loader2, RotateCcw, SquarePen, X } from "lucide-react";
import { onMenu, type MenuEntry } from "./Menu";

export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "xs" | "sm" | "md"; loading?: boolean; icon?: ReactNode }) {
  const variants: Record<Variant, string> = {
    primary: "bg-accent text-accent-fg hover:bg-accent-2",
    secondary: "bg-surface-2 text-fg border border-line hover:border-line-strong hover:bg-surface-3",
    ghost: "text-muted hover:text-fg hover:bg-surface-2",
    danger: "bg-danger-soft text-danger hover:brightness-110",
  };
  const sizes = {
    xs: "h-6 px-2 text-[11px] gap-1 rounded-md touch:h-8 touch:px-2.5 touch:text-[13px]",
    sm: "h-7 px-2.5 text-[12px] gap-1.5 rounded-lg touch:h-9 touch:px-3 touch:text-[14px]",
    md: "h-9 px-3.5 text-[13px] gap-2 rounded-xl touch:h-11 touch:px-4 touch:text-[15px]",
  };
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cn(
        "inline-flex items-center justify-center font-semibold transition select-none active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent whitespace-nowrap",
        variants[variant],
        sizes[size],
        className,
      )}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({ active, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      {...rest}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-lg transition disabled:opacity-40 touch:size-10 touch:[&>svg]:size-5",
        active ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-2 hover:text-fg",
        className,
      )}
    />
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...rest}
      className={cn(
        "h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-[13px] touch:h-11 touch:text-[16px] text-fg placeholder:text-subtle outline-none transition focus:border-accent focus:ring-4 focus:ring-accent-soft",
        className,
      )}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-[12px] font-semibold text-muted touch:text-[14px]">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-subtle touch:text-[13px]">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex items-center gap-2.5 text-left text-[13px] touch:text-[15px]">
      <span className={cn("relative h-5 w-9 shrink-0 rounded-full transition", checked ? "bg-accent" : "bg-surface-3")}>
        <span className={cn("absolute top-0.5 size-4 rounded-full shadow transition-all", checked ? "left-[18px] bg-bg" : "left-0.5 bg-white")} />
      </span>
      {label}
    </button>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 py-1 text-[13px] touch:py-1.5 touch:text-[15px]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--accent)]" />
      {label}
    </label>
  );
}

/** Collapsible panel section with a Lightroom-style header. Right click: own entries + open/close sections. */
export function Section({
  title,
  children,
  defaultOpen = true,
  right,
  id,
  bare,
  menu,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  right?: ReactNode;
  id?: string;
  /** Only the content, without header (used inside the touch tool panels). */
  bare?: boolean;
  /** Extra context menu entries for this section (shown above the open/close entries). */
  menu?: () => MenuEntry[];
}) {
  const key = id ? `immerse.section.${id}` : null;
  const ref = useRef<HTMLElement>(null);
  const [open, setOpenState] = useState(() => {
    if (!key) return defaultOpen;
    const v = localStorage.getItem(key);
    return v === null ? defaultOpen : v === "1";
  });
  const setOpen = (v: boolean) => {
    setOpenState(v);
    if (key) localStorage.setItem(key, v ? "1" : "0");
  };
  const setRef = useRef(setOpen);
  setRef.current = setOpen;
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<SectionsEvent>).detail;
      if (!ref.current || !d.scope.contains(ref.current)) return;
      setRef.current(d.solo ? d.solo === ref.current : d.open);
    };
    window.addEventListener("immerse:sections", h);
    return () => window.removeEventListener("immerse:sections", h);
  }, []);
  if (bare) return <div className="px-3 pb-3 touch:px-4 touch:pb-4">{children}</div>;
  const all = (detail: Omit<SectionsEvent, "scope">) =>
    window.dispatchEvent(new CustomEvent<SectionsEvent>("immerse:sections", { detail: { scope: ref.current?.closest("aside") ?? document.body, ...detail } }));
  return (
    <section
      ref={ref}
      className="border-b border-line"
      onContextMenu={onMenu(() => [
        ...(menu?.() ?? []),
        "-",
        { label: open ? `„${title}“ zuklappen` : `„${title}“ aufklappen`, icon: <ChevronDown className={cn(!open && "-rotate-90")} />, onClick: () => setOpen(!open) },
        { label: "Nur diesen Abschnitt offen", icon: <ChevronsDownUp />, onClick: () => all({ open: false, solo: ref.current }) },
        { label: "Alle aufklappen", icon: <ChevronsUpDown />, onClick: () => all({ open: true }) },
        { label: "Alle zuklappen", icon: <ChevronsDownUp />, onClick: () => all({ open: false }) },
      ])}
    >
      <div className="flex h-9 items-center gap-2 px-3 touch:h-12 touch:px-4">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="flex flex-1 items-center gap-1.5 text-left text-[12px] font-semibold tracking-wide text-fg/90 hover:text-fg touch:text-[15px]"
        >
          <ChevronDown className={cn("size-3.5 text-subtle transition", !open && "-rotate-90")} />
          {title}
        </button>
        {right}
      </div>
      {open && <div className="px-3 pb-3 touch:px-4 touch:pb-4">{children}</div>}
    </section>
  );
}

type SectionsEvent = { scope: Element; open: boolean; solo?: Element | null };

/**
 * Slider row: label, value (editable), slider. Double-click (or double-tap) the label or the slider
 * resets to the default, like in Lightroom.
 */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  def = 0,
  onChange,
  onCommit,
  format,
  track,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  def?: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  format?: (v: number) => string;
  track?: string;
  disabled?: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const last = useRef(0);
  // iOS does not always send pointerup for a range input; touchend is the fallback. Commit each value once.
  const committed = useRef<number | null>(null);
  const fire = (v: number) => {
    if (committed.current === v) return;
    committed.current = v;
    onCommit?.(v);
  };
  const reset = () => {
    onChange(def);
    onCommit?.(def);
  };
  const shown = format ? format(value) : value > 0 && min < 0 ? `+${round(value, step)}` : String(round(value, step));
  const changed = Math.abs(value - def) > 1e-9;
  return (
    <div
      className={cn("group py-[3px] touch:py-1.5", disabled && "pointer-events-none opacity-40")}
      onContextMenu={onMenu(() => [
        { heading: `${label}: ${shown}` },
        { label: "Zurücksetzen", icon: <RotateCcw />, disabled: !changed, onClick: reset },
        { label: "Wert eingeben …", icon: <SquarePen />, onClick: () => setEditing(String(round(value, step))) },
      ])}
    >
      <div className="flex items-center justify-between text-[12px] touch:text-[15px]">
        <button type="button" onDoubleClick={reset} className={cn("truncate text-left", changed ? "text-fg" : "text-muted")} title="Doppelklick: zurücksetzen">
          {label}
        </button>
        {editing !== null ? (
          <input
            autoFocus
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            onBlur={() => {
              const v = Number(editing.replace(",", ".").replace("+", ""));
              if (Number.isFinite(v)) {
                const c = Math.min(max, Math.max(min, v));
                onChange(c);
                onCommit?.(c);
              }
              setEditing(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setEditing(null);
              e.stopPropagation();
            }}
            className="h-5 w-14 rounded bg-surface-3 px-1 text-right text-[12px] tabular-nums outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(String(round(value, step)))}
            className="w-14 text-right tabular-nums text-muted hover:text-fg touch:w-16"
          >
            {shown}
          </button>
        )}
      </div>
      <input
        type="range"
        className="lr"
        min={min}
        max={max}
        step={step}
        value={value}
        style={track ? ({ "--track": track } as React.CSSProperties) : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={(e) => fire(Number((e.target as HTMLInputElement).value))}
        onTouchEnd={(e) => fire(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => fire(Number((e.target as HTMLInputElement).value))}
        onPointerDown={(e) => {
          committed.current = null;
          const now = performance.now();
          if (now - last.current < 330) {
            e.preventDefault();
            reset();
          }
          last.current = now;
        }}
      />
    </div>
  );
}

function round(v: number, step: number) {
  const d = step < 1 ? Math.max(0, -Math.floor(Math.log10(step))) : 0;
  return Number(v.toFixed(d));
}

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={cn(
          "animate-fade-up flex max-h-[90vh] w-full flex-col rounded-2xl border border-line bg-surface shadow-float",
          wide ? "max-w-2xl" : "max-w-md",
        )}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="font-display text-[15px] font-semibold touch:text-[17px]">{title}</h2>
          <IconButton onClick={onClose} aria-label="Schließen">
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="scroll-thin overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

// ---- Toasts ---------------------------------------------------------------------------

type Toast = { id: number; text: string; tone: "info" | "error" | "success"; action?: { label: string; run: () => void } };
let toastId = 0;
const listeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];

export function toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"]) {
  const t = { id: ++toastId, text, tone, action };
  toasts = [...toasts, t];
  listeners.forEach((l) => l(toasts));
  setTimeout(
    () => {
      toasts = toasts.filter((x) => x.id !== t.id);
      listeners.forEach((l) => l(toasts));
    },
    tone === "error" || action ? 7000 : 3500,
  );
}

export function Toaster() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    listeners.add(setList);
    return () => void listeners.delete(setList);
  }, []);
  return (
    <div className="pointer-events-none fixed bottom-24 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      {list.map((t) => (
        <div
          key={t.id}
          className={cn(
            "animate-fade-up glass rounded-xl border px-4 py-2 text-[13px] shadow-float",
            t.tone === "error" ? "border-danger/40 text-danger" : t.tone === "success" ? "border-success/40 text-success" : "border-line text-fg",
          )}
        >
          {t.text}
          {t.action && (
            <button
              className="pointer-events-auto ml-3 rounded-md bg-surface-3 px-2 py-0.5 font-semibold text-fg hover:bg-surface-2 touch:px-3 touch:py-1.5"
              onClick={() => {
                t.action!.run();
                toasts = toasts.filter((x) => x.id !== t.id);
                listeners.forEach((l) => l(toasts));
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
