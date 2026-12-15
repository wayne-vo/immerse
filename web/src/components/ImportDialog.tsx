import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookImage, CheckCircle2, FolderInput, Images, ImagePlus, TriangleAlert } from "lucide-react";
import { api, type ImportResult, type Scope } from "../lib/api";
import { setState } from "../lib/store";
import { AlbumPicker, buildTree, FolderPicker, useAlbums, useFolders } from "./Albums";
import { Button, Checkbox, cn, Field, Input, Modal, toast } from "./ui";

// ---- Opening from anywhere (button, drag and drop) ---------------------------------------

const openers = new Set<(files: File[]) => void>();
export function openImport(files: File[] = []) {
  for (const o of openers) o(files);
}

// ---- Files --------------------------------------------------------------------------------

const RAW = new Set([
  "3fr", "ari", "arw", "bay", "cap", "cr2", "cr3", "crw", "dcr", "dcs", "dng", "drf", "eip", "erf", "fff", "gpr",
  "iiq", "k25", "kdc", "mef", "mos", "mrw", "nef", "nrw", "orf", "ori", "pef", "ptx", "pxn", "raf", "raw", "rw2",
  "rwl", "sr2", "srf", "srw", "x3f",
]);
const OTHER = new Set(["jpg", "jpeg", "heic", "heif", "png", "tif", "tiff", "webp", "avif", "jxl"]);
const ext = (n: string) => /\.([^.]+)$/.exec(n)?.[1].toLowerCase() ?? "";
const stem = (f: File) => (f.webkitRelativePath || f.name).replace(/\.[^.]+$/, "").toLowerCase();
const isRaw = (f: File) => RAW.has(ext(f.name));
const isPhoto = (f: File) => isRaw(f) || OTHER.has(ext(f.name));

function fmtBytes(n: number) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1).replace(".", ",")} GB`;
  return `${Math.max(0.1, n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0).replace(".", ",")} MB`;
}

const dayLabel = (t: number) => new Date(t).toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" });

function defaultAlbumName(files: File[]) {
  if (!files.length) return "";
  const times = files.map((f) => f.lastModified).sort((a, b) => a - b);
  const a = dayLabel(times[0]);
  const b = dayLabel(times[times.length - 1]);
  return a === b ? a : `${a} – ${b}`;
}

/** One file to Immerse, which streams it on to Immich. XHR because fetch has no upload progress. */
function uploadOne(file: File, onProgress: (loaded: number) => void, signal: AbortSignal) {
  return new Promise<ImportResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const q = new URLSearchParams({ name: file.name, modified: String(file.lastModified || Date.now()) });
    xhr.open("POST", `/api/import?${q}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      let body: { error?: string } & Partial<ImportResult> = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.id) resolve(body as ImportResult);
      else reject(new Error(body.error ?? `Fehler ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Verbindung unterbrochen"));
    xhr.onabort = () => reject(new DOMException("Abgebrochen", "AbortError"));
    signal.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}

/** Like Field, but a div: a <label> around several buttons would forward clicks to the first one. */
function Group({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] font-semibold text-muted">{label}</div>
      {children}
      {hint && <div className="text-[11px] text-subtle">{hint}</div>}
    </div>
  );
}

// ---- Dialog -------------------------------------------------------------------------------

type Target = "none" | "album" | "new";
type Phase = "pick" | "run" | "done";

interface Outcome {
  created: number;
  duplicate: number;
  failed: { name: string; error: string }[];
  ids: string[];
  scope: Scope;
}

export function ImportDialog() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [skipJpeg, setSkipJpeg] = useState(true);
  const [rawOnly, setRawOnly] = useState(false);
  const [target, setTarget] = useState<Target>("none");
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newFolder, setNewFolder] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>("pick");
  const [progress, setProgress] = useState({ done: 0, bytes: 0, total: 0, current: "" });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const albums = useAlbums();
  const folders = useFolders();
  const tree = useMemo(() => buildTree(folders.data, albums.data ?? []), [folders.data, albums.data]);

  const add = (list: File[]) => {
    const photos = list.filter(isPhoto);
    if (list.length && !photos.length) toast("Keine Fotos gefunden (RAW, JPEG, HEIC, PNG, TIFF …)", "error");
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.webkitRelativePath || f.name}|${f.size}`));
      const next = [...prev, ...photos.filter((f) => !seen.has(`${f.webkitRelativePath || f.name}|${f.size}`))];
      setNewName((n) => n || defaultAlbumName(next));
      return next;
    });
  };

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useEffect(() => {
    const o = (list: File[]) => {
      setOpen(true);
      if (phaseRef.current === "done") {
        setFiles([]);
        setOutcome(null);
        setNewName("");
        setPhase("pick");
      }
      if (list.length && phaseRef.current !== "run") add(list);
    };
    openers.add(o);
    return () => void openers.delete(o);
  }, []);

  // Which files go: RAW+JPEG pairs (same name) keep only the RAW, or RAW only.
  const chosen = useMemo(() => {
    let list = files;
    if (rawOnly) list = list.filter(isRaw);
    else if (skipJpeg) {
      const raws = new Set(list.filter(isRaw).map(stem));
      list = list.filter((f) => isRaw(f) || !raws.has(stem(f)));
    }
    return list;
  }, [files, rawOnly, skipJpeg]);
  const counts = useMemo(() => {
    const raw = files.filter(isRaw).length;
    const raws = new Set(files.filter(isRaw).map(stem));
    const pairs = files.filter((f) => !isRaw(f) && raws.has(stem(f))).length;
    return { raw, other: files.length - raw, pairs };
  }, [files]);
  const totalBytes = chosen.reduce((s, f) => s + f.size, 0);
  const span = useMemo(() => {
    if (!chosen.length) return "";
    const t = chosen.map((f) => f.lastModified).sort((a, b) => a - b);
    const a = dayLabel(t[0]);
    const b = dayLabel(t[t.length - 1]);
    return a === b ? a : `${a} bis ${b}`;
  }, [chosen]);

  const ready = chosen.length > 0 && (target === "none" || (target === "album" && !!albumId) || (target === "new" && !!newName.trim()));

  const close = () => {
    if (phase === "run") return;
    setOpen(false);
    if (phase === "done") {
      setFiles([]);
      setOutcome(null);
      setNewName("");
      setPhase("pick");
    }
  };

  const start = async () => {
    const list = chosen;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase("run");
    const total = list.reduce((s, f) => s + f.size, 0);
    const loaded = new Map<number, number>();
    let doneBytes = 0;
    let done = 0;
    const ids: string[] = [];
    const out: Outcome = { created: 0, duplicate: 0, failed: [], ids, scope: { kind: "all" } };
    const tick = (current: string) =>
      setProgress({ done, bytes: doneBytes + [...loaded.values()].reduce((a, b) => a + b, 0), total, current });
    tick("");

    // Two uploads at a time: keeps the line busy without flooding Immich.
    let next = 0;
    const worker = async () => {
      while (next < list.length && !ctrl.signal.aborted) {
        const i = next++;
        const f = list[i];
        loaded.set(i, 0);
        tick(f.name);
        try {
          const r = await uploadOne(f, (b) => (loaded.set(i, b), tick(f.name)), ctrl.signal);
          ids.push(r.id);
          if (r.status === "duplicate") out.duplicate++;
          else out.created++;
        } catch (e) {
          if ((e as Error).name !== "AbortError") out.failed.push({ name: f.name, error: (e as Error).message });
        } finally {
          loaded.delete(i);
          doneBytes += f.size;
          done++;
          tick("");
        }
      }
    };
    await Promise.all([worker(), worker()]);

    try {
      if (ids.length && target === "album" && albumId) {
        await api(`/api/albums/${albumId}/assets`, { method: "PUT", json: { assetIds: ids } });
        const a = albums.data?.find((x) => x.id === albumId);
        out.scope = { kind: "album", id: albumId, name: a?.name ?? "Album" };
      } else if (ids.length && target === "new") {
        const a = await api<{ id: string; name: string }>("/api/albums", { method: "POST", json: { name: newName.trim(), folderId: newFolder, assetIds: ids } });
        out.scope = { kind: "album", id: a.id, name: a.name };
      }
    } catch (e) {
      toast(`Album: ${(e as Error).message}`, "error");
    }
    for (const k of ["albums", "folders", "months", "assets"]) void qc.invalidateQueries({ queryKey: [k] });
    setOutcome(out);
    setPhase("done");
    abort.current = null;
  };

  const pct = progress.total ? Math.round((progress.bytes / progress.total) * 100) : 0;
  const supportsDir = typeof document !== "undefined" && "webkitdirectory" in document.createElement("input");

  return (
    <>
      <input ref={fileInput} type="file" multiple hidden accept={[...RAW, ...OTHER].map((e) => `.${e}`).join(",") + ",image/*"} onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ""))} />
      <input
        ref={dirInput}
        type="file"
        hidden
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={(e) => (add([...(e.target.files ?? [])]), (e.target.value = ""))}
      />
      <Modal
        open={open}
        onClose={close}
        wide
        title="Fotos importieren"
        footer={
          phase === "pick" ? (
            <>
              <Button variant="ghost" onClick={close}>
                Abbrechen
              </Button>
              <Button variant="primary" disabled={!ready} onClick={() => void start()} icon={<ImagePlus className="size-4" />}>
                {chosen.length ? `${chosen.length} ${chosen.length === 1 ? "Foto" : "Fotos"} importieren` : "Importieren"}
              </Button>
            </>
          ) : phase === "run" ? (
            <Button variant="ghost" onClick={() => abort.current?.abort()}>
              Abbrechen
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                Schließen
              </Button>
              {outcome && outcome.ids.length > 0 && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setState({ scope: outcome.scope, selection: [], module: "library" });
                    close();
                  }}
                >
                  Fotos anzeigen
                </Button>
              )}
            </>
          )
        }
      >
        {phase === "pick" && (
          <div className="space-y-4">
            <div
              onDragOver={(e) => (e.preventDefault(), setDragging(true))}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                add([...e.dataTransfer.files]);
              }}
              className={cn(
                "rounded-2xl border border-dashed p-5 text-center transition",
                dragging ? "border-accent bg-accent-soft" : "border-line-strong bg-bg/40",
              )}
            >
              <Images className="mx-auto mb-2 size-7 text-subtle" />
              <p className="text-[13px] text-muted">
                Fotos von Kamera, Speicherkarte oder Festplatte hierher ziehen
                <br />
                oder auswählen:
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Button onClick={() => fileInput.current?.click()} icon={<ImagePlus className="size-4" />}>
                  Dateien wählen
                </Button>
                {supportsDir && (
                  <Button onClick={() => dirInput.current?.click()} icon={<FolderInput className="size-4" />}>
                    Ganzen Ordner wählen
                  </Button>
                )}
              </div>
            </div>

            {files.length > 0 && (
              <div className="rounded-xl border border-line bg-surface-2/60 p-3 text-[12.5px]">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold text-fg">
                    {chosen.length} {chosen.length === 1 ? "Foto" : "Fotos"} · {fmtBytes(totalBytes)}
                  </span>
                  <button className="text-subtle hover:text-fg" onClick={() => (setFiles([]), setNewName(""))}>
                    Auswahl leeren
                  </button>
                </div>
                <div className="mt-0.5 text-muted">
                  {counts.raw} RAW, {counts.other} andere{span ? ` · ${span}` : ""}
                </div>
                <div className="mt-2 space-y-1.5">
                  {counts.pairs > 0 && !rawOnly && (
                    <Checkbox checked={skipJpeg} onChange={setSkipJpeg} label={`JPEG weglassen, wenn es dazu ein RAW gibt (${counts.pairs})`} />
                  )}
                  {counts.raw > 0 && counts.other > 0 && <Checkbox checked={rawOnly} onChange={setRawOnly} label="Nur RAW-Dateien importieren" />}
                </div>
              </div>
            )}

            <Group label="Ziel" hint="Alle Fotos landen in Immich in der Zeitleiste. Fotos, die Immich schon hat, werden nicht doppelt angelegt.">
              <div className="grid gap-1.5 sm:grid-cols-3">
                {(
                  [
                    ["none", "Nur „Alle Fotos“", <Images key="i" className="size-4" />],
                    ["album", "Vorhandenes Album", <BookImage key="b" className="size-4" />],
                    ["new", "Neues Album", <ImagePlus key="n" className="size-4" />],
                  ] as const
                ).map(([id, label, icon]) => (
                  <button
                    key={id}
                    onClick={() => setTarget(id)}
                    className={cn(
                      "flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-[12.5px] transition",
                      target === id ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:border-line-strong hover:text-fg",
                    )}
                  >
                    {icon}
                    {label}
                  </button>
                ))}
              </div>
            </Group>
            {target === "album" && <AlbumPicker value={albumId} onChange={setAlbumId} />}
            {target === "new" && (
              <div className="space-y-3">
                <Field label="Name des Albums">
                  <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="z. B. Urlaub Juni" />
                </Field>
                <Group label="In Ordner">
                  <FolderPicker roots={tree.roots} value={newFolder} onChange={setNewFolder} />
                </Group>
              </div>
            )}
          </div>
        )}

        {phase === "run" && (
          <div className="space-y-3 py-2">
            <div className="flex items-baseline justify-between text-[13px]">
              <span className="font-semibold">
                {progress.done} von {chosen.length} hochgeladen
              </span>
              <span className="text-muted tabular-nums">
                {fmtBytes(progress.bytes)} / {fmtBytes(progress.total)}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-3">
              <div className="bg-accent-gradient h-full transition-[width] duration-300" style={{ width: `${pct}%` }} />
            </div>
            <p className="truncate text-[12px] text-subtle">{progress.current || " "}</p>
            <p className="text-[12px] text-subtle">Bitte das Fenster offen lassen, bis der Import fertig ist.</p>
          </div>
        )}

        {phase === "done" && outcome && (
          <div className="space-y-3 py-1 text-[13px]">
            <div className="flex items-center gap-2 font-semibold">
              {outcome.failed.length ? <TriangleAlert className="size-5 text-warning" /> : <CheckCircle2 className="size-5 text-success" />}
              Import abgeschlossen
            </div>
            <ul className="space-y-0.5 text-muted">
              <li>{outcome.created} neu in Immich</li>
              {outcome.duplicate > 0 && <li>{outcome.duplicate} waren schon vorhanden (nicht doppelt angelegt)</li>}
              {outcome.scope.kind === "album" && <li>Im Album „{outcome.scope.name}“</li>}
              {outcome.failed.length > 0 && <li className="text-danger">{outcome.failed.length} fehlgeschlagen</li>}
            </ul>
            {outcome.failed.length > 0 && (
              <div className="scroll-thin max-h-40 overflow-y-auto rounded-xl border border-line bg-bg/40 p-2 text-[12px]">
                {outcome.failed.map((f) => (
                  <div key={f.name} className="truncate">
                    <span className="text-fg">{f.name}</span> <span className="text-subtle">– {f.error}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
