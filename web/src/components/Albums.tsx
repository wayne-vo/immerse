import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookImage, ChevronRight, Ellipsis, Eye, Folder as FolderIcon, FolderInput, FolderMinus, FolderOpen, FolderPlus, Loader2, Pencil, Plus } from "lucide-react";
import { onMenu, type MenuEntry } from "./Menu";
import { api, type Album, type Folder, type FolderData, type Scope } from "../lib/api";
import { getState, setState, useApp } from "../lib/store";
import { Button, cn, IconButton, Input, Modal, Section, toast, Toggle } from "./ui";
import { addToAlbum } from "../lib/cull";

// ---- Data -------------------------------------------------------------------------------

export function useAlbums() {
  return useQuery({ queryKey: ["albums"], queryFn: () => api<Album[]>("/api/albums") });
}

export function useFolders() {
  return useQuery({
    queryKey: ["folders"],
    queryFn: () => api<FolderData>("/api/folders"),
    // While the server reads the albums' folders from the photos' tags, ask again until it is done.
    refetchInterval: (q) => (q.state.data?.syncing ? 3000 : false),
  });
}

export interface FolderNode extends Folder {
  children: FolderNode[];
  albums: Album[];
  depth: number;
  /** Photos in all albums below this folder (an album counted once). */
  count: number;
}

/** Builds the folder tree; albums without a folder (or in a folder that is gone) come back as `loose`. */
export function buildTree(data: FolderData | undefined, albums: Album[]) {
  const nodes = new Map<string, FolderNode>();
  for (const f of data?.folders ?? []) nodes.set(f.id, { ...f, children: [], albums: [], depth: 0, count: 0 });
  const roots: FolderNode[] = [];
  for (const n of nodes.values()) {
    const p = n.parentId !== null ? nodes.get(n.parentId) : undefined;
    if (p) p.children.push(n);
    else roots.push(n);
  }
  const loose: Album[] = [];
  for (const a of albums) {
    const f = data?.albums[a.id];
    const n = f !== undefined ? nodes.get(f) : undefined;
    if (n) n.albums.push(a);
    else loose.push(a);
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "de", { sensitivity: "base", numeric: true });
  const finish = (list: FolderNode[], depth: number): number => {
    list.sort(byName);
    let total = 0;
    for (const n of list) {
      n.depth = depth;
      n.count = n.albums.reduce((s, a) => s + a.count, 0) + finish(n.children, depth + 1);
      total += n.count;
    }
    return total;
  };
  finish(roots, 0);
  return { roots, loose, nodes };
}

/** Folders in tree order, for pickers. */
export function flatFolders(roots: FolderNode[]) {
  const out: FolderNode[] = [];
  const walk = (list: FolderNode[]) => {
    for (const n of list) {
      out.push(n);
      walk(n.children);
    }
  };
  walk(roots);
  return out;
}

// ---- Scope row (shared with the catalog) -------------------------------------------------

function sameScope(a: Scope, b: Scope) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function ScopeItem({
  scope,
  icon,
  label,
  count,
  right,
  indent = 0,
  menu,
}: {
  scope: Scope;
  icon?: ReactNode;
  label: string;
  count?: number;
  right?: ReactNode;
  indent?: number;
  /** Context menu entries (right click); "Anzeigen" comes first by itself. */
  menu?: MenuEntry[];
}) {
  const cur = useApp((s) => s.scope);
  const active = sameScope(cur, scope);
  return (
    <div
      onContextMenu={onMenu(() => menu && [{ label: "Anzeigen", icon: <Eye />, onClick: () => setState({ scope, selection: [] }) }, "-", ...menu])}
      className={cn(
        "group relative flex w-full items-center rounded-lg transition",
        active ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
    >
      <button
        data-scope
        onClick={() => setState({ scope, selection: [] })}
        className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-1 text-left text-[12.5px] touch:py-2.5 touch:text-[15px] touch:[&>svg]:size-[18px]"
        style={{ paddingLeft: 8 + indent * 14 }}
      >
        {icon}
        <span className="flex-1 truncate">{label}</span>
        {count !== undefined && <span className="text-[11px] text-subtle tabular-nums touch:text-[13px]">{count}</span>}
      </button>
      {right}
    </div>
  );
}

// ---- Small menu ---------------------------------------------------------------------------

type RowItem = { label: string; onClick: () => void; danger?: boolean; icon?: ReactNode };

function RowMenu({ items }: { items: RowItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", h);
    return () => window.removeEventListener("pointerdown", h);
  }, [open]);
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        title="Mehr"
        onClick={() => setOpen(!open)}
        className={cn(
          "mr-1 rounded-md p-1 text-subtle transition hover:bg-surface-3 hover:text-fg",
          // Always visible on touch screens, on hover elsewhere.
          open ? "opacity-100" : "opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100",
        )}
      >
        <Ellipsis className="size-3.5" />
      </button>
      {open && (
        <div className="animate-fade-up absolute top-7 right-0 z-30 w-52 touch:top-9 touch:w-64 rounded-xl border border-line-strong bg-surface-2 p-1 shadow-float">
          {items.map((it) => (
            <button
              key={it.label}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              className={cn(
                "block w-full rounded-lg px-2.5 py-1.5 text-left text-[12.5px] hover:bg-surface-3 touch:py-2.5 touch:text-[15px]",
                it.danger ? "text-danger" : "text-fg",
              )}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Dialogs ------------------------------------------------------------------------------

function NameDialog({
  title,
  initial,
  confirm,
  onClose,
  onSave,
}: {
  title: string;
  initial: string;
  confirm: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSave(name.trim());
      onClose();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void save()}>
            {confirm}
          </Button>
        </>
      }
    >
      <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} placeholder="Name" />
    </Modal>
  );
}

/** Pick a folder (or none) from the tree. `exclude` hides a folder and everything below it. */
export function FolderPicker({
  roots,
  value,
  onChange,
  exclude,
}: {
  roots: FolderNode[];
  value: string | null;
  onChange: (id: string | null) => void;
  exclude?: string;
}) {
  const list = flatFolders(roots);
  const hidden = new Set<string>();
  if (exclude !== undefined) {
    const mark = (n: FolderNode) => {
      hidden.add(n.id);
      n.children.forEach(mark);
    };
    const ex = list.find((n) => n.id === exclude);
    if (ex) mark(ex);
  }
  const row = (id: string | null, label: string, depth: number) => (
    <button
      key={id ?? "none"}
      onClick={() => onChange(id)}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg py-1.5 pr-2 text-left text-[13px]",
        value === id ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
      style={{ paddingLeft: 10 + depth * 16 }}
    >
      {id === null ? <BookImage className="size-4" /> : <FolderIcon className="size-4" />}
      <span className="truncate">{label}</span>
    </button>
  );
  return (
    <div className="scroll-thin max-h-64 space-y-0.5 overflow-y-auto rounded-xl border border-line bg-bg/40 p-1">
      {row(null, "Kein Ordner (oberste Ebene)", 0)}
      {list.filter((n) => !hidden.has(n.id)).map((n) => row(n.id, n.name, n.depth))}
    </div>
  );
}

/**
 * The folder a new album goes into: shown as a path, "Ändern" opens the tree, and a new folder can be created right
 * there (inside the chosen one). `null` = no folder.
 */
export function AlbumFolderChooser({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const qc = useQueryClient();
  const albums = useAlbums();
  const folders = useFolders();
  const { roots, nodes } = useMemo(() => buildTree(folders.data, albums.data ?? []), [folders.data, albums.data]);
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = value !== null ? nodes.get(value) : undefined;
  const create = async () => {
    const name = (newName ?? "").trim();
    if (!name) return;
    setBusy(true);
    try {
      const res = await api<{ id: string }>("/api/folders", { method: "POST", json: { name, parentId: value } });
      await qc.invalidateQueries({ queryKey: ["folders"] });
      onChange(res.id);
      setNewName(null);
      setOpen(false);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-line">
      <div className="flex items-center gap-2 px-3 py-2">
        <FolderIcon className="size-4 shrink-0 text-subtle" />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-subtle touch:text-[12.5px]">Ordner</div>
          <div className="truncate text-[13px] font-medium touch:text-[15px]">{chosen ? chosen.path.split("/").join(" › ") : "Kein Ordner"}</div>
        </div>
        <Button size="sm" onClick={() => (setOpen(!open), setNewName(null))}>
          {open ? "Fertig" : "Ändern"}
        </Button>
      </div>
      {open && (
        <div className="space-y-2 border-t border-line p-2">
          {newName === null ? (
            <Button size="sm" icon={<FolderPlus className="size-3.5" />} onClick={() => setNewName("")}>
              {chosen ? `Neuer Ordner in „${chosen.name}“` : "Neuer Ordner"}
            </Button>
          ) : (
            <div className="flex gap-2">
              <Input autoFocus placeholder="Name des Ordners" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void create()} />
              <Button variant="primary" loading={busy} disabled={!newName.trim()} onClick={() => void create()}>
                Anlegen
              </Button>
            </div>
          )}
          <FolderPicker roots={roots} value={value} onChange={(id) => (onChange(id), setOpen(false))} />
        </div>
      )}
    </div>
  );
}

/** "Neues Album": name, folder (preset when opened inside a folder) and, if photos are selected, those photos. */
function NewAlbumDialog({ folderId, onClose, onDone }: { folderId: string | null; onClose: () => void; onDone: (folderId: string | null) => void }) {
  const qc = useQueryClient();
  const selection = useApp((s) => s.selection);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | null>(folderId);
  const [withSel, setWithSel] = useState(selection.length > 0);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const ids = withSel ? selection : [];
      const a = await api<{ id: string; name: string }>("/api/albums", { method: "POST", json: { name: name.trim(), folderId: folder, assetIds: ids } });
      void qc.invalidateQueries({ queryKey: ["albums"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      onDone(folder);
      onClose();
      setState({ scope: { kind: "album", id: a.id, name: a.name }, selection: [] });
      toast(ids.length ? `Album „${a.name}“ mit ${ids.length} ${ids.length === 1 ? "Foto" : "Fotos"} angelegt` : `Album „${a.name}“ angelegt – jetzt Fotos hinzufügen`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title="Neues Album"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void save()}>
            Anlegen
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} placeholder="Name des Albums" />
        <AlbumFolderChooser value={folder} onChange={setFolder} />
        {selection.length > 0 ? (
          <Toggle checked={withSel} onChange={setWithSel} label={<span className="text-[13px] touch:text-[15px]">{selection.length} ausgewählte {selection.length === 1 ? "Foto" : "Fotos"} hinzufügen</span>} />
        ) : (
          <p className="text-[12px] text-subtle touch:text-[14px]">Tipp: Fotos vorher auswählen, dann kommen sie direkt ins Album. Sonst danach über „Zu Album hinzufügen“.</p>
        )}
      </div>
    </Modal>
  );
}

function MoveDialog({
  title,
  roots,
  current,
  exclude,
  onClose,
  onMove,
}: {
  title: string;
  roots: FolderNode[];
  current: string | null;
  exclude?: string;
  onClose: () => void;
  onMove: (id: string | null) => Promise<void>;
}) {
  const [target, setTarget] = useState<string | null>(current);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onMove(target);
                onClose();
              } catch (e) {
                toast((e as Error).message, "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            Verschieben
          </Button>
        </>
      }
    >
      <FolderPicker roots={roots} value={target} onChange={setTarget} exclude={exclude} />
    </Modal>
  );
}

// ---- Tree ---------------------------------------------------------------------------------

type Dialog =
  | { kind: "newFolder"; parentId: string | null }
  | { kind: "rename"; folder: FolderNode }
  | { kind: "moveFolder"; folder: FolderNode }
  | { kind: "moveAlbum"; album: Album; current: string | null }
  | { kind: "newAlbum"; folderId: string | null };

const DRAG_ALBUM = "application/x-immerse-album";
const DRAG_FOLDER = "application/x-immerse-folder";

function loadOpen(): Set<string> {
  try {
    // Keyed by tag path: tag ids change when a folder is renamed or moved.
    return new Set((JSON.parse(localStorage.getItem("immerse.openFolders") ?? "[]") as unknown[]).filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

/** The "Alben" section of the catalog: albums from Immich, grouped in folders (Immich tags, see server folders.ts). */
export function AlbumTree() {
  const qc = useQueryClient();
  const albums = useAlbums();
  const folders = useFolders();
  const { roots, loose } = useMemo(() => buildTree(folders.data, albums.data ?? []), [folders.data, albums.data]);
  const [open, setOpen] = useState(loadOpen);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dropOn, setDropOn] = useState<string | "root" | null>(null);
  const scope = useApp((s) => s.scope);

  /** Opens/closes a folder (by id); remembered by path, which survives renaming a parent elsewhere less often than ids. */
  const toggle = (id: string, force?: boolean) =>
    setOpen((prev) => {
      const key = folders.data?.folders.find((f) => f.id === id)?.path ?? id;
      const next = new Set(prev);
      if (force ?? !next.has(key)) next.add(key);
      else next.delete(key);
      localStorage.setItem("immerse.openFolders", JSON.stringify([...next]));
      return next;
    });

  const refresh = () => void qc.invalidateQueries({ queryKey: ["folders"] });
  /** Opens a folder like a directory (sub-folders and albums above, photos without an album below) and unfolds it. */
  const openFolder = (n: FolderNode) => {
    setState({ scope: { kind: "folder", id: n.id, name: n.name }, selection: [] });
    toggle(n.id, true);
  };
  const assign = async (albumId: string, folderId: string | null) => {
    await api("/api/folders/assign", { method: "PUT", json: { albumIds: [albumId], folderId } });
    refresh();
  };
  const moveFolder = async (id: string, parentId: string | null) => {
    await api(`/api/folders/${id}`, { method: "PATCH", json: { parentId } });
    refresh();
  };

  // Drag and drop: albums and folders onto a folder, or onto the section to take them out.
  const dropProps = (target: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (![...e.dataTransfer.types].some((t) => t === DRAG_ALBUM || t === DRAG_FOLDER)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(target ?? "root");
    },
    onDragLeave: () => setDropOn(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropOn(null);
      const album = e.dataTransfer.getData(DRAG_ALBUM);
      const folder = e.dataTransfer.getData(DRAG_FOLDER);
      const run = album ? assign(album, target) : folder && folder !== target ? moveFolder(folder, target) : null;
      run?.then(() => target !== null && toggle(target, true)).catch((err: Error) => toast(err.message, "error"));
    },
  });

  const albumItems = (a: Album, folderId: string | null): RowItem[] => [
    { label: "In Ordner verschieben …", icon: <FolderInput />, onClick: () => setDialog({ kind: "moveAlbum", album: a, current: folderId }) },
  ];
  const folderItems = (n: FolderNode): RowItem[] => [
    { label: "Öffnen", icon: <FolderOpen />, onClick: () => openFolder(n) },
    { label: "Alle Fotos im Ordner", icon: <Eye />, onClick: () => setState({ scope: { kind: "folder", id: n.id, name: n.name, all: true }, selection: [] }) },
    { label: "Neues Album hier …", icon: <BookImage />, onClick: () => setDialog({ kind: "newAlbum", folderId: n.id }) },
    { label: "Neuer Unterordner …", icon: <FolderPlus />, onClick: () => setDialog({ kind: "newFolder", parentId: n.id }) },
    { label: "Umbenennen …", icon: <Pencil />, onClick: () => setDialog({ kind: "rename", folder: n }) },
    { label: "Verschieben …", icon: <FolderInput />, onClick: () => setDialog({ kind: "moveFolder", folder: n }) },
    {
      label: "Ordner auflösen",
      icon: <FolderMinus />,
      danger: true,
      onClick: () =>
        void api(`/api/folders/${n.id}`, { method: "DELETE" })
          .then(() => {
            refresh();
            toast(`Ordner „${n.name}“ aufgelöst, die Alben bleiben erhalten`);
          })
          .catch((e: Error) => toast(e.message, "error")),
    },
  ];

  const albumRow = (a: Album, folderId: string | null, depth: number) => (
    <div key={a.id} draggable onDragStart={(e) => e.dataTransfer.setData(DRAG_ALBUM, a.id)}>
      <ScopeItem
        scope={{ kind: "album", id: a.id, name: a.name }}
        icon={<BookImage className="size-3.5 shrink-0" />}
        label={a.name}
        count={a.count}
        indent={depth}
        right={<RowMenu items={albumItems(a, folderId)} />}
        menu={albumItems(a, folderId)}
      />
    </div>
  );

  const folderRow = (n: FolderNode): ReactNode => {
    const isOpen = open.has(n.path);
    return (
      <div key={`f${n.id}`}>
        <div
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            e.dataTransfer.setData(DRAG_FOLDER, n.id);
          }}
          {...dropProps(n.id)}
          onContextMenu={onMenu(() => [
            { heading: n.name },
            { label: isOpen ? "Zuklappen" : "Aufklappen", icon: <ChevronRight className={cn(isOpen && "rotate-90")} />, onClick: () => toggle(n.id) },
            "-",
            ...folderItems(n),
          ])}
          className={cn(
            "group relative flex items-center rounded-lg text-muted transition hover:bg-surface-2 hover:text-fg",
            dropOn === n.id && "bg-accent-soft ring-1 ring-accent",
            scope.kind === "folder" && scope.id === n.id && "bg-accent-soft text-fg",
          )}
        >
          <button
            onClick={() => toggle(n.id)}
            title={isOpen ? "Zuklappen" : "Aufklappen"}
            className="flex shrink-0 items-center self-stretch py-1.5 touch:py-2.5"
            style={{ paddingLeft: 2 + n.depth * 14 }}
          >
            <ChevronRight className={cn("size-3.5 shrink-0 transition", isOpen && "rotate-90")} />
          </button>
          <button
            onClick={() => openFolder(n)}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1.5 text-left text-[12.5px] touch:py-2.5 touch:text-[15px]"
          >
            {isOpen ? <FolderOpen className="size-3.5 shrink-0" /> : <FolderIcon className="size-3.5 shrink-0" />}
            <span className="flex-1 truncate font-medium">{n.name}</span>
            <span className="text-[11px] text-subtle tabular-nums touch:text-[13px]">{n.count}</span>
          </button>
          <RowMenu items={folderItems(n)} />
        </div>
        {isOpen && (
          <div>
            {n.children.map(folderRow)}
            {n.albums.map((a) => albumRow(a, n.id, n.depth + 1))}
            {!n.children.length && !n.albums.length && (
              <p className="py-1 text-[11.5px] text-subtle" style={{ paddingLeft: 24 + n.depth * 14 }}>
                Leer – Alben hierher ziehen
              </p>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <Section
      title="Alben"
      id="albums"
      menu={() => [
        { label: "Neuer Ordner …", icon: <FolderPlus />, onClick: () => setDialog({ kind: "newFolder", parentId: null }) },
        { label: "Neues Album …", icon: <BookImage />, onClick: () => setDialog({ kind: "newAlbum", folderId: null }) },
      ]}
      right={
        <div className="flex items-center">
          <IconButton title="Neuer Ordner" onClick={() => setDialog({ kind: "newFolder", parentId: null })}>
            <FolderPlus className="size-3.5" />
          </IconButton>
          <IconButton title="Neues Album" onClick={() => setDialog({ kind: "newAlbum", folderId: null })}>
            <BookImage className="size-3.5" />
          </IconButton>
        </div>
      }
    >
      <div {...dropProps(null)} className={cn("-mx-1 rounded-lg px-1 pb-1", dropOn === "root" && "ring-1 ring-accent/60")}>
        {(albums.isLoading || folders.isLoading) && <Loader2 className="size-4 animate-spin text-subtle" />}
        {folders.data?.syncing && (
          <p className="flex items-center gap-1.5 py-1 text-[11.5px] text-subtle">
            <Loader2 className="size-3 animate-spin" /> Ordner werden aus den Tags gelesen …
          </p>
        )}
        {roots.map(folderRow)}
        {loose.map((a) => albumRow(a, null, 0))}
        {albums.data && !albums.data.length && !roots.length && <p className="text-[12px] text-subtle">Keine Alben</p>}
      </div>

      {dialog?.kind === "newFolder" && (
        <NameDialog
          title="Neuer Ordner"
          initial=""
          confirm="Anlegen"
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            await api("/api/folders", { method: "POST", json: { name, parentId: dialog.parentId } });
            if (dialog.parentId !== null) toggle(dialog.parentId, true);
            refresh();
          }}
        />
      )}
      {dialog?.kind === "newAlbum" && (
        <NewAlbumDialog folderId={dialog.folderId} onClose={() => setDialog(null)} onDone={(f) => (f !== null ? toggle(f, true) : undefined, refresh())} />
      )}
      {dialog?.kind === "rename" && (
        <NameDialog
          title="Ordner umbenennen"
          initial={dialog.folder.name}
          confirm="Speichern"
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            await api(`/api/folders/${dialog.folder.id}`, { method: "PATCH", json: { name } });
            refresh();
          }}
        />
      )}
      {dialog?.kind === "moveFolder" && (
        <MoveDialog
          title={`„${dialog.folder.name}“ verschieben nach`}
          roots={roots}
          current={dialog.folder.parentId}
          exclude={dialog.folder.id}
          onClose={() => setDialog(null)}
          onMove={(id) => moveFolder(dialog.folder.id, id)}
        />
      )}
      {dialog?.kind === "moveAlbum" && (
        <MoveDialog
          title={`„${dialog.album.name}“ verschieben nach`}
          roots={roots}
          current={dialog.current}
          onClose={() => setDialog(null)}
          onMove={(id) => assign(dialog.album.id, id)}
        />
      )}
    </Section>
  );
}

/** Pick an existing album, shown inside its folders. */
export function AlbumPicker({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const albums = useAlbums();
  const folders = useFolders();
  const { roots, loose } = useMemo(() => buildTree(folders.data, albums.data ?? []), [folders.data, albums.data]);
  const albumBtn = (a: Album, depth: number) => (
    <button
      key={a.id}
      onClick={() => onChange(a.id)}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg py-1.5 pr-2 text-left text-[13px]",
        value === a.id ? "bg-accent-soft text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
      )}
      style={{ paddingLeft: 10 + depth * 16 }}
    >
      <BookImage className="size-4 shrink-0" />
      <span className="flex-1 truncate">{a.name}</span>
      <span className="text-[11px] text-subtle tabular-nums">{a.count}</span>
    </button>
  );
  const folder = (n: FolderNode): ReactNode => (
    <div key={`f${n.id}`}>
      <div className="flex items-center gap-2 py-1.5 text-[12px] font-semibold text-subtle" style={{ paddingLeft: 10 + n.depth * 16 }}>
        <FolderIcon className="size-3.5" />
        {n.name}
      </div>
      {n.children.map(folder)}
      {n.albums.map((a) => albumBtn(a, n.depth + 1))}
    </div>
  );
  if (albums.isLoading) return <Loader2 className="size-4 animate-spin text-subtle" />;
  if (!albums.data?.length) return <p className="text-[12.5px] text-subtle">Noch keine Alben vorhanden.</p>;
  return (
    <div className="scroll-thin max-h-56 space-y-0.5 overflow-y-auto rounded-xl border border-line bg-bg/40 p-1">
      {roots.map(folder)}
      {loose.map((a) => albumBtn(a, 0))}
    </div>
  );
}

// ---- "Zu Album hinzufügen …" from the photo menu -------------------------------------------

const addOpeners = new Set<(ids: string[]) => void>();
/** Opens the album dialog for these photos (from the photo context menu). */
export function openAddToAlbum(ids: string[]) {
  for (const o of addOpeners) o(ids);
}

/** Mounted once in App: pick an album or name a new one, then the photos are added. */
export function AddToAlbumHost() {
  const [ids, setIds] = useState<string[] | null>(null);
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const albums = useAlbums();
  useEffect(() => {
    const o = (x: string[]) => {
      setIds(x);
      setAlbumId(null);
      setNewName("");
      // A new album goes into the folder the photos were picked in, unless changed.
      const scope = getState().scope;
      setFolder(scope.kind === "folder" ? scope.id : null);
    };
    addOpeners.add(o);
    return () => void addOpeners.delete(o);
  }, []);
  const close = () => !busy && setIds(null);
  const album = albums.data?.find((a) => a.id === albumId);
  const ok = !!ids?.length && (!!album || !!newName.trim());
  const run = async () => {
    if (!ids || !ok) return;
    setBusy(true);
    try {
      await addToAlbum(ids, newName.trim() ? { newName: newName.trim(), folderId: folder } : { id: album!.id, name: album!.name });
      setIds(null);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={!!ids}
      onClose={close}
      title={ids && ids.length > 1 ? `${ids.length} Fotos zu Album hinzufügen` : "Zu Album hinzufügen"}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Abbrechen
          </Button>
          <Button variant="primary" onClick={run} disabled={!ok} loading={busy}>
            Hinzufügen
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <AlbumPicker
          value={newName.trim() ? null : albumId}
          onChange={(id) => {
            setAlbumId(id);
            setNewName("");
          }}
        />
        <Input
          placeholder="… oder neues Album"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void run()}
        />
        {newName.trim() && <AlbumFolderChooser value={folder} onChange={setFolder} />}
      </div>
    </Modal>
  );
}

// ---- Folder contents above the grid ------------------------------------------------------

/**
 * A folder opened like a directory: its sub-folders and the albums lying in it as tiles above the grid,
 * which then shows the folder's photos without an album (the same structure as in the other app on Immich).
 */
export function FolderContents({ id }: { id: string }) {
  const [newAlbum, setNewAlbum] = useState(false);
  const albums = useAlbums();
  const folders = useFolders();
  const { nodes } = useMemo(() => buildTree(folders.data, albums.data ?? []), [folders.data, albums.data]);
  const node = nodes.get(id);
  if (!node) return null;
  const parent = node.parentId !== null ? nodes.get(node.parentId) : undefined;
  const open = (scope: Scope) => setState({ scope, selection: [] });
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "de", { sensitivity: "base", numeric: true });
  const list = [...node.albums].sort(byName);
  return (
    <div className="shrink-0 border-b border-line">
      {newAlbum && <NewAlbumDialog folderId={id} onClose={() => setNewAlbum(false)} onDone={() => undefined} />}
      <div className="scroll-thin flex gap-3 overflow-x-auto px-4 py-3 touch:px-3">
        {parent && (
          <Tile
            title={`Zurück zu „${parent.name}“`}
            label={parent.name}
            sub="Übergeordneter Ordner"
            icon={<FolderOpen className="size-7" strokeWidth={1.5} />}
            onClick={() => open({ kind: "folder", id: parent.id, name: parent.name })}
            muted
          />
        )}
        {node.children.map((f) => (
          <Tile
            key={f.id}
            label={f.name}
            sub={`${f.children.length ? `${f.children.length} Ordner · ` : ""}${f.albums.length} ${f.albums.length === 1 ? "Album" : "Alben"}`}
            icon={<FolderIcon className="size-8" strokeWidth={1.5} />}
            onClick={() => open({ kind: "folder", id: f.id, name: f.name })}
            menu={() => [
              { heading: f.name },
              { label: "Öffnen", icon: <FolderOpen />, onClick: () => open({ kind: "folder", id: f.id, name: f.name }) },
              { label: "Alle Fotos im Ordner", icon: <Eye />, onClick: () => open({ kind: "folder", id: f.id, name: f.name, all: true }) },
            ]}
          />
        ))}
        {list.map((a) => (
          <Tile
            key={a.id}
            label={a.name}
            sub={`${a.count} Fotos`}
            cover={a.cover}
            badge
            icon={<BookImage className="size-8" strokeWidth={1.5} />}
            onClick={() => open({ kind: "album", id: a.id, name: a.name })}
            menu={() => [
              { heading: a.name },
              { label: "Album öffnen", icon: <BookImage />, onClick: () => open({ kind: "album", id: a.id, name: a.name }) },
            ]}
          />
        ))}
        <Tile label="Neues Album" sub="in diesem Ordner" icon={<Plus className="size-7" strokeWidth={1.5} />} onClick={() => setNewAlbum(true)} muted />
        {folders.data?.syncing && (
          <div className="flex shrink-0 items-center gap-1.5 self-center text-[12px] text-subtle">
            <Loader2 className="size-3.5 animate-spin" /> Alben werden zugeordnet …
          </div>
        )}
      </div>
    </div>
  );
}

function Tile({
  label,
  sub,
  icon,
  cover,
  badge,
  muted,
  title,
  onClick,
  menu,
}: {
  label: string;
  sub: string;
  icon: ReactNode;
  cover?: string | null;
  /** Marks an album (vs. a folder). */
  badge?: boolean;
  muted?: boolean;
  title?: string;
  onClick: () => void;
  menu?: () => MenuEntry[];
}) {
  return (
    <button onClick={onClick} onContextMenu={menu ? onMenu(menu) : undefined} title={title ?? label} className="group w-28 shrink-0 text-left touch:w-32">
      <div
        className={cn(
          "relative flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-surface-2 text-subtle ring-1 ring-line transition group-hover:ring-accent",
          muted && "bg-transparent ring-0 border border-dashed border-line",
        )}
      >
        {cover ? <img src={`/api/assets/${cover}/thumb`} alt="" loading="lazy" draggable={false} className="size-full object-cover" /> : icon}
        {badge && (
          <span className="absolute top-1.5 left-1.5 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10.5px] font-medium text-white">
            <BookImage className="size-3" /> Album
          </span>
        )}
      </div>
      <div className="mt-1.5 truncate text-[12.5px] font-medium text-fg touch:text-[14px]">{label}</div>
      <div className="truncate text-[11px] text-subtle touch:text-[12.5px]">{sub}</div>
    </button>
  );
}
