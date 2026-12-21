/**
 * Context menu for photos (right click, or press and hold on the iPad/iPhone) instead of the browser's
 * "save image / share / copy" menu. Used by the grid, filmstrip, loupe, compare and the series overview.
 */
import { ArchiveRestore, BookMinus, BookPlus, CheckSquare, Heart, HeartOff, Trash2, ClipboardCopy, ClipboardPaste, Columns2, ExternalLink, Flag, FlagOff, Info, Layers, Maximize, RotateCcw, Send, Share2, SlidersHorizontal, Undo2 } from "lucide-react";
import { api, type AssetInfo } from "../lib/api";
import { copySettings, DEFAULT_COPY_GROUPS, fetchRecipes, pasteSettings, resetMany } from "../lib/actions";
import { openCompare, openLoupe, openSeries, removeFromAlbum, restorePhotos, setFavorite, setFlag, setRating, trashPhotos } from "../lib/cull";
import { openAddToAlbum } from "./Albums";
import { seriesMap } from "../lib/filters";
import { getState, setState, visibleAssets } from "../lib/store";
import { Stars } from "./Cull";
import { openFinalize } from "./dialogs";
import { openInfo } from "./PhotoInfo";
import { openShare } from "./ShareDialog";
import { toast } from "./ui";
import { openMenu, useLongPress, type MenuEntry } from "./Menu";

/** Opens the menu for a photo. A photo outside the selection becomes the selection. */
export function openPhotoMenu(id: string, x: number, y: number, extra?: MenuEntry[]) {
  const s = getState();
  if (!s.selection.includes(id)) setState({ selection: [id], current: id, anchor: id });
  openMenu(x, y, [...photoEntries(id), ...(extra?.length ? ["-" as const, ...extra] : [])]);
}

/** Long press (touch) and right click for a photo cell. */
export function usePhotoPress(id: string) {
  return useLongPress((x, y) => openPhotoMenu(id, x, y));
}

/** A button showing a photo: click as given, right click / press and hold opens the photo menu. */
export function PhotoButton({ id, onClick, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { id: string; onClick: () => void }) {
  const press = usePhotoPress(id);
  return (
    <button
      type="button"
      {...rest}
      onClick={() => !press.consumed() && onClick()}
      onPointerDown={press.onPointerDown}
      onPointerMove={press.onPointerMove}
      onPointerUp={press.onPointerUp}
      onPointerCancel={press.onPointerCancel}
      onContextMenu={press.onContextMenu}
    />
  );
}

/** Menu entries for a photo (and the rest of the selection, if it belongs to it). */
export function photoEntries(id: string): MenuEntry[] {
  const s = getState();
  const ids = s.selection.includes(id) ? s.selection : [id];
  const many = ids.length > 1;
  const a = s.assets.find((x) => x.id === id);
  if (!a) return [];
  const sel = s.assets.filter((x) => ids.includes(x.id));
  const series = seriesMap(s.assets).get(id);
  const rating = sel.every((x) => (x.rating ?? 0) === (a.rating ?? 0)) ? (a.rating ?? 0) : 0;
  const flag = sel.every((x) => x.flag === a.flag) ? a.flag : 0;
  const fav = sel.every((x) => x.favorite);
  const inDevelop = s.module === "develop" && s.view === "grid";
  if (s.scope.kind === "trash")
    return [
      { heading: many ? `${ids.length} Fotos` : a.name },
      { label: many ? `Wiederherstellen (${ids.length})` : "Wiederherstellen", icon: <ArchiveRestore />, onClick: () => restorePhotos(ids) },
      "-",
      s.view !== "loupe" && { label: "Ansehen (Vollbild)", icon: <Maximize />, hint: "E", onClick: () => openLoupe(a.id) },
      many && ids.length <= 4 && { label: "Vergleichen", icon: <Columns2 />, hint: "C", onClick: () => openCompare(ids) },
      s.view === "grid" &&
        !many && {
          label: "Alle auswählen",
          icon: <CheckSquare />,
          hint: "⌘A",
          onClick: () => setState((st) => ({ selection: visibleAssets(st).map((x) => x.id) })),
        },
      !many && infoEntry(a.id),
      !many && openInImmich(a.id),
    ];
  return [
    { heading: many ? `${ids.length} Fotos` : a.name },
    {
      custom: (close) => (
        <div className="flex items-center justify-between px-1.5 pb-1">
          <Stars value={rating} onChange={(n) => (close(), void setRating(ids, n))} />
        </div>
      ),
    },
    "-",
    flag !== 1 && { label: "Markieren", icon: <Flag />, hint: "M", onClick: () => setFlag(ids, 1) },
    flag !== -1 && { label: "Ablehnen", icon: <FlagOff />, hint: "X", onClick: () => setFlag(ids, -1) },
    (flag !== 0 || many) && { label: "Markierung aufheben", icon: <Undo2 />, hint: "U", onClick: () => setFlag(ids, 0) },
    fav
      ? { label: "Kein Favorit", icon: <HeartOff />, hint: "F", onClick: () => setFavorite(ids, false) }
      : { label: "Favorit", icon: <Heart />, hint: "F", onClick: () => setFavorite(ids, true) },
    "-",
    !many && !inDevelop && {
      label: "Entwickeln",
      icon: <SlidersHorizontal />,
      hint: "D",
      onClick: () => setState({ current: a.id, selection: [a.id], module: "develop", view: "grid" }),
    },
    s.view !== "loupe" && { label: "Sichten (Vollbild)", icon: <Maximize />, hint: "E", onClick: () => openLoupe(a.id) },
    series && s.view !== "series" && { label: `Serie anzeigen (${series.ids.length} Fotos)`, icon: <Layers />, onClick: () => openSeries(series.ids, a.id) },
    series &&
      !many &&
      s.view === "grid" &&
      s.module === "library" && {
        label: "Ganze Serie auswählen",
        icon: <CheckSquare />,
        onClick: () => setState({ selection: [...series.ids], current: a.id, anchor: a.id }),
      },
    many && ids.length <= 4 && { label: "Vergleichen", icon: <Columns2 />, hint: "C", onClick: () => openCompare(ids) },
    s.view === "grid" &&
      !many &&
      s.module === "library" && {
        label: "Alle auswählen",
        icon: <CheckSquare />,
        hint: "⌘A",
        onClick: () => setState((st) => ({ selection: visibleAssets(st).map((x) => x.id) })),
      },
    "-",
    !many && !!a.edited &&
      {
        label: "Einstellungen kopieren",
        icon: <ClipboardCopy />,
        hint: inDevelop ? "⌘⇧C" : undefined,
        onClick: async () => {
          const r = (await fetchRecipes([a.id]))[a.id];
          if (r) copySettings(r, DEFAULT_COPY_GROUPS);
        },
      },
    !!s.clipboard && {
      label: many ? `Einstellungen einfügen (${ids.length})` : "Einstellungen einfügen",
      icon: <ClipboardPaste />,
      hint: "⌘⇧V",
      onClick: () => pasteSettings(ids),
    },
    sel.some((x) => x.edited) && {
      label: many ? `Bearbeitung zurücksetzen (${ids.length})` : "Bearbeitung zurücksetzen",
      icon: <RotateCcw />,
      danger: true,
      onClick: () => confirm(many ? `Bearbeitung von ${ids.length} Fotos zurücksetzen?` : "Bearbeitung zurücksetzen?") && resetMany(ids),
    },
    "-",
    {
      label: many ? `Teilen (${ids.length}) …` : "Teilen …",
      icon: <Share2 />,
      hint: "⌘⇧E",
      onClick: () => openShare(ids),
    },
    {
      label: many ? `Finalisieren (${ids.length}) …` : "Finalisieren …",
      icon: <Send />,
      onClick: () => openFinalize(ids),
    },
    {
      label: many ? `Zu Album hinzufügen (${ids.length}) …` : "Zu Album hinzufügen …",
      icon: <BookPlus />,
      onClick: () => openAddToAlbum(ids),
    },
    s.scope.kind === "album" && {
      label: many ? `Aus Album entfernen (${ids.length})` : "Aus Album entfernen",
      icon: <BookMinus />,
      onClick: () => removeFromAlbum(ids),
    },
    !many && infoEntry(a.id),
    !many && openInImmich(a.id),
    "-",
    {
      label: many ? `In den Papierkorb (${ids.length})` : "In den Papierkorb",
      icon: <Trash2 />,
      hint: "⌫",
      danger: true,
      onClick: () => trashPhotos(ids),
    },
  ];
}

const infoEntry = (id: string): MenuEntry => ({ label: "Aufnahmedaten", icon: <Info />, hint: "I", onClick: () => openInfo(id) });

function openInImmich(id: string): MenuEntry {
  return {
    label: "In Immich öffnen",
    icon: <ExternalLink />,
    onClick: async () => {
      // open the window right away (pop-up blockers), then point it at Immich
      const w = window.open("", "_blank");
      try {
        const info = await api<AssetInfo>(`/api/assets/${id}/info`);
        if (info.immichLink && w) w.location.href = info.immichLink;
        else w?.close();
      } catch (e) {
        w?.close();
        toast((e as Error).message, "error");
      }
    },
  };
}
