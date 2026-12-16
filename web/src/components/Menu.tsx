/**
 * App-wide context menu (right click, or press and hold on touch where it makes sense).
 *
 * Every right click in the app ends here: a component that has something useful to offer passes its entries via
 * `menuProps` / `openMenu`; everywhere else the click does nothing. The browser's own menu (and on the iPad the
 * "Writing Tools" / "Look Up" callout) never shows, except inside text fields, which get a small own
 * cut/copy/paste menu.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ClipboardCopy, ClipboardPaste, Copy, Scissors, TextSelect } from "lucide-react";
import { cn, toast } from "./ui";

export type MenuItem = {
  label: string;
  icon?: ReactNode;
  onClick: () => unknown;
  danger?: boolean;
  disabled?: boolean;
  /** shortcut shown on the right, like "⌘Z" */
  hint?: string;
  checked?: boolean;
};
/** An item, "-" (separator), a small heading, custom content (e.g. stars), or nothing (skipped). */
export type MenuEntry = MenuItem | "-" | { heading: string } | { custom: (close: () => void) => ReactNode } | false | null | undefined;

type State = { x: number; y: number; entries: MenuEntry[] } | null;
let menu: State = null;
const subs = new Set<() => void>();
const set = (m: State) => {
  menu = m;
  subs.forEach((f) => f());
};

/** Drops empty entries and separators that would stand at the start, at the end or twice. */
function tidy(entries: MenuEntry[]) {
  const out: Exclude<MenuEntry, false | null | undefined>[] = [];
  for (const e of entries) {
    if (!e) continue;
    if (e === "-" && (!out.length || out[out.length - 1] === "-")) continue;
    out.push(e);
  }
  while (out[out.length - 1] === "-") out.pop();
  return out;
}

export function openMenu(x: number, y: number, entries: MenuEntry[]) {
  const t = tidy(entries);
  if (!t.length) return false;
  set({ x, y, entries: t });
  return true;
}

export function closeMenu() {
  set(null);
}

/**
 * onContextMenu handler for an area. `build` returns the entries at the moment of the click; when it returns
 * nothing, the click passes on to the area around it (and in the end to nothing).
 */
export function onMenu(build: (e: React.MouseEvent) => MenuEntry[] | null | undefined | false) {
  return (e: React.MouseEvent) => {
    // text fields keep their own cut/copy/paste menu (MenuHost)
    if (e.defaultPrevented || textField(e.target)) return;
    const entries = build(e);
    if (!entries || !tidy(entries).length) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(e.clientX, e.clientY, entries);
  };
}

/**
 * Press and hold for touch (opens the menu after ~0.5 s without moving). Spread the handlers on the element and
 * check `consumed()` in its click handler so the click that ends a long press does nothing else.
 */
export function useLongPress(open: (x: number, y: number) => void) {
  const t = useRef<{ timer: number; x: number; y: number } | null>(null);
  const fired = useRef(false);
  const clear = () => {
    if (t.current) window.clearTimeout(t.current.timer);
    t.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      if (e.pointerType === "mouse") return;
      const x = e.clientX;
      const y = e.clientY;
      clear();
      t.current = {
        x,
        y,
        timer: window.setTimeout(() => {
          fired.current = true;
          navigator.vibrate?.(10);
          open(x, y);
        }, 480),
      };
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (t.current && Math.hypot(e.clientX - t.current.x, e.clientY - t.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      clear();
      // iOS also sends contextmenu after a long press: the menu is open already
      if (!fired.current) open(e.clientX, e.clientY);
      fired.current = true;
    },
    /** The click that ends a long press must not do anything else. */
    consumed: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
  };
}

// ---- text fields ----------------------------------------------------------------------------

const TEXT_TYPES = new Set(["text", "search", "url", "email", "tel", "password", "number", ""]);

function textField(t: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  const el = (t as HTMLElement | null)?.closest?.("input, textarea");
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type)) return el;
  return null;
}

function textEntries(el: HTMLInputElement | HTMLTextAreaElement): MenuEntry[] {
  let hasSel = false;
  try {
    hasSel = el.selectionStart !== null && el.selectionStart !== el.selectionEnd;
  } catch {
    /* number inputs have no selection */
  }
  const ro = el.readOnly || el.disabled;
  const secret = el instanceof HTMLInputElement && el.type === "password";
  return [
    !ro && !secret && { label: "Ausschneiden", icon: <Scissors />, hint: "⌘X", disabled: !hasSel, onClick: () => (el.focus(), document.execCommand("cut")) },
    !secret && { label: "Kopieren", icon: <ClipboardCopy />, hint: "⌘C", disabled: !hasSel, onClick: () => (el.focus(), document.execCommand("copy")) },
    !ro && {
      label: "Einfügen",
      icon: <ClipboardPaste />,
      hint: "⌘V",
      onClick: async () => {
        try {
          const text = await navigator.clipboard.readText();
          el.focus();
          // insertText keeps the field's undo and fires React's onChange
          if (!document.execCommand("insertText", false, text)) el.setRangeText(text, el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
        } catch {
          toast("Einfügen nicht erlaubt – bitte ⌘V verwenden", "error");
        }
      },
    },
    "-",
    { label: "Alles auswählen", icon: <TextSelect />, hint: "⌘A", disabled: !el.value, onClick: () => (el.focus(), el.select()) },
  ];
}

function copyEntries(text: string): MenuEntry[] {
  return [
    {
      label: "Kopieren",
      icon: <Copy />,
      onClick: () =>
        navigator.clipboard?.writeText(text).then(
          () => toast("Kopiert", "success"),
          () => toast("Kopieren nicht möglich", "error"),
        ),
    },
  ];
}

// ---- host -------------------------------------------------------------------------------------

/** Renders the open menu and swallows every right click no component handled. Mount once. */
export function MenuHost() {
  const m = useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => menu,
  );
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      const field = textField(e.target);
      if (field) {
        openMenu(e.clientX, e.clientY, textEntries(field));
        return;
      }
      // text meant to be copied (codes, secrets): data-copy="…"
      const copy = (e.target as HTMLElement | null)?.closest?.("[data-copy]")?.getAttribute("data-copy");
      if (copy) openMenu(e.clientX, e.clientY, copyEntries(copy));
    };
    window.addEventListener("contextmenu", h);
    return () => window.removeEventListener("contextmenu", h);
  }, []);

  useLayoutEffect(() => {
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(m.x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(m.y, window.innerHeight - r.height - 8)),
    });
  }, [m]);

  useEffect(() => {
    if (!m) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        set(null);
      }
    };
    const away = () => set(null);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
    };
  }, [m]);

  if (!m) return null;
  const close = () => set(null);
  return createPortal(
    <div
      className="fixed inset-0 z-[70]"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
      onWheel={close}
      // a right click outside closes the menu; on another spot it opens the menu there (like a desktop)
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.target !== e.currentTarget) return;
        close();
        const under = document.elementFromPoint(e.clientX, e.clientY);
        under?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
      }}
    >
      <div
        ref={ref}
        style={pos}
        role="menu"
        // keep the focus where it is (text field menu works on the focused field)
        onMouseDown={(e) => e.preventDefault()}
        className="animate-fade-up scroll-thin absolute max-h-[calc(100%-16px)] w-64 overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-float select-none touch:w-72"
      >
        {m.entries.map((e, i) => {
          if (!e) return null;
          if (e === "-") return <div key={i} className="my-1 h-px bg-line" />;
          if ("heading" in e)
            return (
              <div key={i} className="truncate px-2.5 pt-1 pb-1.5 text-[11.5px] font-semibold text-subtle touch:text-[13px]">
                {e.heading}
              </div>
            );
          if ("custom" in e) return <div key={i}>{e.custom(close)}</div>;
          return (
            <button
              key={i}
              role="menuitem"
              disabled={e.disabled}
              onClick={() => {
                close();
                void e.onClick();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40 touch:py-2.5 touch:text-[15px]",
                e.danger ? "text-danger" : "text-fg",
              )}
            >
              <span className="flex w-4 shrink-0 justify-center text-muted [&>svg]:size-4">{e.checked ? <Check /> : e.icon}</span>
              <span className="min-w-0 flex-1 truncate">{e.label}</span>
              {e.hint && <span className="shrink-0 text-[11px] text-subtle touch:text-[12.5px]">{e.hint}</span>}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
