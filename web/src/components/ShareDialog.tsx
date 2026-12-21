/**
 * "Teilen": exports edited photos as files in a chosen format, size and quality and hands them to the system
 * share sheet (iPhone/iPad) or saves them (desktop). Immich stays untouched – nothing is finalized.
 */
import { useEffect, useRef, useState } from "react";
import { Download, Share2 } from "lucide-react";
import { useApp } from "../lib/store";
import type { Recipe } from "../lib/engine/recipe";
import {
  canShareFiles,
  downloadBlob,
  exportPhoto,
  FORMATS,
  loadShareOptions,
  META,
  saveShareOptions,
  savedRecipe,
  shareFiles,
  SHARE_MAX_EDGE,
  SIZES,
  uniqueNames,
  zipFiles,
  type ShareOptions,
} from "../lib/share";
import { useLayout } from "../lib/layout";
import { Button, cn, Input, Modal, Slider, toast } from "./ui";

type Live = Record<string, Recipe | null>;
const openers = new Set<(ids: string[], live?: Live) => void>();

/** Opens the share dialog for these photos. `live` = recipes not saved yet (open in the editor). */
export function openShare(ids: string[], live?: Live) {
  for (const o of openers) o(ids, live);
}

/** Mounted once in App. */
export function ShareHost() {
  const [req, setReq] = useState<{ ids: string[]; live?: Live } | null>(null);
  useEffect(() => {
    const o = (ids: string[], live?: Live) => setReq({ ids, live });
    openers.add(o);
    return () => void openers.delete(o);
  }, []);
  if (!req || !req.ids.length) return null;
  return <ShareDialog key={req.ids.join(",")} ids={req.ids} live={req.live} onClose={() => setReq(null)} />;
}

function Seg<T extends string | number>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1 rounded-lg bg-surface-2 p-0.5 text-[12px] touch:text-[14px]">
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          onClick={() => onChange(o.id)}
          className={cn("flex-1 rounded-md px-2 py-1 font-semibold whitespace-nowrap touch:py-1.5", value === o.id ? "bg-surface-3 text-fg" : "text-subtle hover:text-fg")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-1.5 text-[12px] font-semibold text-muted touch:text-[14px]">{children}</div>;
}

const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);

type Phase = { kind: "setup" } | { kind: "work"; done: number; step: string } | { kind: "ready"; files: File[]; zip: Blob | null };

function ShareDialog({ ids, live, onClose }: { ids: string[]; live?: Live; onClose: () => void }) {
  const assets = useApp((s) => s.assets);
  const layout = useLayout();
  const touch = layout !== "desktop";
  const cap = SHARE_MAX_EDGE[layout];
  const [o, setO] = useState<ShareOptions>(loadShareOptions);
  const [custom, setCustom] = useState(() => !SIZES.some((s) => s.edge === loadShareOptions().longEdge));
  const [phase, setPhase] = useState<Phase>({ kind: "setup" });
  const cancel = useRef(false);
  const many = ids.length > 1;
  const names = new Map(assets.map((a) => [a.id, a.name]));
  const fmt = FORMATS.find((f) => f.id === o.format)!;
  const set = (p: Partial<ShareOptions>) =>
    setO((x) => {
      const n = { ...x, ...p };
      saveShareOptions(n);
      return n;
    });

  const run = async () => {
    cancel.current = false;
    const files: File[] = [];
    let failed = 0;
    for (let i = 0; i < ids.length; i++) {
      if (cancel.current) break;
      const id = ids[i];
      const step = (s: string) => setPhase({ kind: "work", done: i, step: s });
      step("Lade Bearbeitung");
      try {
        const recipe = live && id in live ? live[id] : await savedRecipe(id);
        files.push(await exportPhoto(id, recipe, o, step, cap));
      } catch (e) {
        failed++;
        toast(`${names.get(id) ?? "Foto"}: ${(e as Error).message}`, "error");
      }
    }
    if (cancel.current || !files.length) {
      setPhase({ kind: "setup" });
      return;
    }
    const list = uniqueNames(files);
    let zip: Blob | null = null;
    // several files and no share sheet: one ZIP instead of a download per photo
    if (list.length > 1 && !canShareFiles(list)) {
      setPhase({ kind: "work", done: ids.length, step: "Packe ZIP" });
      zip = await zipFiles(list);
    }
    if (failed) toast(`${failed} von ${ids.length} Fotos konnten nicht exportiert werden.`, "error");
    setPhase({ kind: "ready", files: list, zip });
  };

  const close = () => {
    cancel.current = true;
    onClose();
  };

  const title = many ? `${ids.length} Fotos teilen` : "Foto teilen";

  if (phase.kind === "ready") {
    const { files, zip } = phase;
    const share = canShareFiles(files);
    const total = files.reduce((s, f) => s + f.size, 0);
    const save = () => (zip ? downloadBlob(zip, "Immerse-Fotos.zip") : files.forEach((f) => downloadBlob(f, f.name)));
    return (
      <Modal
        open
        onClose={close}
        title={title}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPhase({ kind: "setup" })}>
              Zurück
            </Button>
            <Button variant={share ? "secondary" : "primary"} icon={<Download className="size-4" />} onClick={save}>
              {zip ? "ZIP sichern" : touch ? "Sichern" : "Herunterladen"}
            </Button>
            {share && (
              <Button
                variant="primary"
                icon={<Share2 className="size-4" />}
                onClick={() =>
                  void shareFiles(files).then(
                    (ok) => ok && close(),
                    (e: Error) => toast(`Teilen nicht möglich: ${e.message}`, "error"),
                  )
                }
              >
                Teilen …
              </Button>
            )}
          </>
        }
      >
        <p className="text-[13px] text-muted touch:text-[15px]">
          {files.length === 1 ? "Die Datei ist fertig." : `${files.length} Dateien sind fertig`} ({mb(total)}).{" "}
          {share ? "„Teilen …“ öffnet das Teilen-Menü des Geräts (Nachrichten, Mail, In Fotos sichern …)." : ""}
        </p>
        <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto text-[12px] text-subtle touch:text-[14px]">
          {files.map((f) => (
            <li key={f.name} className="flex justify-between gap-3">
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 tabular-nums">{mb(f.size)}</span>
            </li>
          ))}
        </ul>
      </Modal>
    );
  }

  if (phase.kind === "work")
    return (
      <Modal
        open
        onClose={close}
        title={title}
        footer={
          <Button variant="ghost" onClick={() => (cancel.current = true)}>
            Abbrechen
          </Button>
        }
      >
        <div className="text-[13px] text-muted touch:text-[15px]">
          {many ? `Foto ${Math.min(phase.done + 1, ids.length)} von ${ids.length}: ` : ""}
          {phase.step} …
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3">
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.round(((phase.done + 0.5) / ids.length) * 100)}%` }} />
        </div>
        <p className="mt-3 text-[12px] text-subtle">Das Rendern läuft in diesem Fenster. Bitte offen lassen.</p>
      </Modal>
    );

  return (
    <Modal
      open
      onClose={close}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Abbrechen
          </Button>
          <Button variant="primary" icon={<Share2 className="size-4" />} onClick={() => void run()}>
            {many ? `${ids.length} Dateien erstellen` : "Datei erstellen"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <Label>Dateityp</Label>
          <Seg value={o.format} options={FORMATS} onChange={(format) => set({ format })} />
          <p className="mt-1 text-[11.5px] text-subtle touch:text-[13px]">{fmt.hint}</p>
        </div>
        {fmt.lossy && (
          <Slider label="Qualität" value={o.quality} min={10} max={100} def={90} onChange={(quality) => set({ quality })} />
        )}
        <div>
          <Label>Größe (lange Kante in Pixeln)</Label>
          <Seg
            value={custom ? -1 : o.longEdge}
            options={[...SIZES.map((s) => ({ id: s.edge, label: s.label })), { id: -1, label: "Eigene" }]}
            onChange={(edge) => {
              if (edge === -1) {
                setCustom(true);
                if (!o.longEdge) set({ longEdge: 3000 });
              } else {
                setCustom(false);
                set({ longEdge: edge });
              }
            }}
          />
          {touch && (!o.longEdge || o.longEdge > cap) && (
            <p className="mt-1 text-[11.5px] text-subtle touch:text-[13px]">
              Auf diesem Gerät höchstens {cap} px (mehr schafft der Speicher des Browsers nicht). Größer geht am Computer.
            </p>
          )}
          {custom && (
            <div className="mt-2 flex items-center gap-2 text-[12px] text-subtle touch:text-[14px]">
              <Input
                type="number"
                inputMode="numeric"
                min={64}
                max={20000}
                className="w-28"
                value={o.longEdge || ""}
                onChange={(e) => set({ longEdge: Math.max(0, Math.min(20000, Math.round(Number(e.target.value) || 0))) })}
              />
              px – kleiner als das Original wird nicht vergrößert.
            </div>
          )}
        </div>
        <div>
          <Label>Metadaten</Label>
          <Seg value={o.meta} options={META} onChange={(meta) => set({ meta })} />
          <p className="mt-1 text-[11.5px] text-subtle touch:text-[13px]">{META.find((m) => m.id === o.meta)!.hint}</p>
        </div>
        <p className="rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-subtle touch:text-[13px]">
          Erstellt nur eine Datei mit der aktuellen Bearbeitung. In Immich ändert sich nichts – das Foto bleibt bearbeitbar und wird nicht finalisiert.
        </p>
      </div>
    </Modal>
  );
}
