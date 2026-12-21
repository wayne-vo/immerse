/**
 * Bulk editing tools shared by Library (right panel) and Develop (left panel):
 * presets, copy/paste, sync, reset, finalize.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCopy, ClipboardPaste, Pencil, Plus, RefreshCcw, Send, Share2, Trash2, Wand2 } from "lucide-react";
import { onMenu } from "./Menu";
import { api, type Preset } from "../lib/api";
import { applyToMany, copySettings, fetchRecipes, pasteSettings, resetMany } from "../lib/actions";
import { GROUPS, type Group, type Recipe } from "../lib/engine/recipe";
import { getState, targets, useApp } from "../lib/store";
import { useLayout } from "../lib/layout";
import { GroupDialog, openFinalize } from "./dialogs";
import { openShare } from "./ShareDialog";
import { Button, cn, Input, Modal, Section, toast } from "./ui";

export function usePresets() {
  return useQuery({ queryKey: ["presets"], queryFn: () => api<Preset[]>("/api/presets") });
}

export function PresetList({ onApply, currentRecipe }: { onApply: (p: Preset) => void; currentRecipe?: () => Recipe }) {
  const { data: presets } = usePresets();
  const qc = useQueryClient();
  const [saveOpen, setSaveOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [name, setName] = useState("");
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [rename, setRename] = useState<{ p: Preset; name: string } | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ["presets"] });
  const remove = async (p: Preset) => {
    if (!confirm(`Preset „${p.name}“ löschen?`)) return;
    await api(`/api/presets/${p.id}`, { method: "DELETE" });
    await reload();
  };
  const update = async (p: Preset) => {
    if (!currentRecipe) return;
    const g = presetGroups(p);
    const r = currentRecipe();
    const rec: Recipe = {};
    for (const x of g) (rec as Record<string, unknown>)[x] = (r as Record<string, unknown>)[x] ?? null;
    await api(`/api/presets/${p.id}`, { method: "PUT", json: { recipe: { ...rec, _groups: g } } });
    await reload();
    toast(`Preset „${p.name}“ aktualisiert`, "success");
  };
  const saveName = async () => {
    if (!rename?.name.trim()) return;
    await api(`/api/presets/${rename.p.id}`, { method: "PUT", json: { name: rename.name.trim() } });
    await reload();
    setRename(null);
  };
  const save = async () => {
    if (!currentRecipe || !groups) return;
    const r = currentRecipe();
    const rec: Recipe = {};
    for (const g of groups) (rec as Record<string, unknown>)[g] = (r as Record<string, unknown>)[g] ?? null;
    await api("/api/presets", { method: "POST", json: { name, recipe: { ...rec, _groups: groups } } });
    await qc.invalidateQueries({ queryKey: ["presets"] });
    setSaveOpen(false);
    setName("");
    toast("Preset gespeichert", "success");
  };
  return (
    <Section
      title="Presets"
      id="presets"
      menu={() => [currentRecipe && { label: "Neues Preset aus aktuellem Foto …", icon: <Plus />, onClick: () => setGroupsOpen(true) }]}
      right={
        currentRecipe && (
          <button title="Neues Preset aus aktuellem Foto" onClick={() => setGroupsOpen(true)} className="text-subtle hover:text-fg">
            <Plus className="size-4" />
          </button>
        )
      }
    >
      {!presets?.length && <p className="text-[12px] text-subtle">Noch keine Presets. {currentRecipe ? "Mit + aus dem aktuellen Foto anlegen." : "Im Entwickeln-Modul mit + anlegen."}</p>}
      <div className="space-y-0.5">
        {presets?.map((p) => (
          <div
            key={p.id}
            className="group flex items-center rounded-lg hover:bg-surface-2"
            onContextMenu={onMenu(() => [
              { heading: p.name },
              { label: "Anwenden", icon: <Wand2 />, onClick: () => onApply(p) },
              currentRecipe && { label: "Mit aktuellem Foto aktualisieren", icon: <RefreshCcw />, onClick: () => update(p) },
              { label: "Umbenennen …", icon: <Pencil />, onClick: () => setRename({ p, name: p.name }) },
              "-",
              { label: "Löschen", icon: <Trash2 />, danger: true, onClick: () => remove(p) },
            ])}
          >
            <button className="flex-1 truncate px-2 py-1.5 text-left text-[12.5px]" onClick={() => onApply(p)} title="Anwenden">
              {p.name}
            </button>
            <button
              className="px-2 text-subtle opacity-0 group-hover:opacity-100 hover:text-danger"
              title="Löschen"
              onClick={() => void remove(p)}
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
      <Modal
        open={!!rename}
        onClose={() => setRename(null)}
        title="Preset umbenennen"
        footer={
          <Button variant="primary" disabled={!rename?.name.trim()} onClick={() => void saveName()}>
            Speichern
          </Button>
        }
      >
        <Input
          autoFocus
          value={rename?.name ?? ""}
          onChange={(e) => rename && setRename({ ...rename, name: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && void saveName()}
        />
      </Modal>
      <GroupDialog
        open={groupsOpen}
        title="Preset: was soll es enthalten?"
        action="Weiter"
        onClose={() => setGroupsOpen(false)}
        onConfirm={(g) => {
          setGroups(g);
          setGroupsOpen(false);
          setSaveOpen(true);
        }}
      />
      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Preset speichern"
        footer={
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            Speichern
          </Button>
        }
      >
        <Input autoFocus placeholder="Name, z. B. „Warm & kontrastreich“" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && save()} />
      </Modal>
    </Section>
  );
}

/** Groups stored in a preset (all of them for older presets). */
export function presetGroups(p: Preset): Group[] {
  const g = (p.recipe as { _groups?: Group[] })._groups;
  return g?.length ? g : GROUPS.filter((x) => (p.recipe as Record<string, unknown>)[x] !== undefined);
}

/** Both bulk sections as the desktop panels show them: transfer settings, then finalize. */
export function BulkSection({ getCurrentRecipe }: { getCurrentRecipe: () => Promise<Recipe | null> }) {
  return (
    <>
      <TransferSection getCurrentRecipe={getCurrentRecipe} />
      <FinalizeSection />
    </>
  );
}

/** Copy/paste/sync state and dialogs for the selection; `dialogs` must be rendered once. */
export function useTransfer(getCurrentRecipe: () => Promise<Recipe | null>) {
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const clipboard = useApp((s) => s.clipboard);
  const [copyOpen, setCopyOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const n = selection.length || (current ? 1 : 0);
  const others = selection.filter((id) => id !== current);
  const dialogs = (
    <>
      <GroupDialog
        open={copyOpen}
        title="Einstellungen kopieren"
        action="Kopieren"
        onClose={() => setCopyOpen(false)}
        initial={clipboard?.groups}
        onConfirm={async (groups) => {
          setCopyOpen(false);
          const r = await getCurrentRecipe();
          copySettings(r ?? {}, groups);
        }}
      />
      <GroupDialog
        open={syncOpen}
        title={`Synchronisieren auf ${others.length} Foto${others.length === 1 ? "" : "s"}`}
        action="Synchronisieren"
        onClose={() => setSyncOpen(false)}
        initial={clipboard?.groups}
        onConfirm={async (groups) => {
          setSyncOpen(false);
          const r = await getCurrentRecipe();
          await applyToMany(others, r ?? {}, groups);
          toast(`Auf ${others.length} Fotos übertragen`, "success");
        }}
      />
    </>
  );
  return {
    n,
    others,
    canCopy: !!current,
    canPaste: !!clipboard && n > 0,
    copy: () => setCopyOpen(true),
    paste: () => void pasteSettings(targets()),
    sync: () => setSyncOpen(true),
    dialogs,
  };
}
export type Transfer = ReturnType<typeof useTransfer>;

/** Compact copy/paste(/sync) buttons for the edit panels; the caller renders `t.dialogs`. */
export function TransferButtons({ t, className }: { t: Transfer; className?: string }) {
  return (
    <div className={cn("grid grid-cols-2 gap-1.5", className)}>
      <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} disabled={!t.canCopy} onClick={t.copy} title="Einstellungen kopieren (⌘⇧C)">
        Kopieren…
      </Button>
      <Button size="sm" icon={<ClipboardPaste className="size-3.5" />} disabled={!t.canPaste} onClick={t.paste} title="Einstellungen einfügen (⌘⇧V)">
        Einfügen{t.n > 1 ? ` (${t.n})` : ""}
      </Button>
      {t.others.length > 0 && (
        <Button
          size="sm"
          icon={<RefreshCcw className="size-3.5" />}
          onClick={t.sync}
          className="col-span-2"
          title="Einstellungen des aktiven Fotos auf die übrige Auswahl übertragen"
        >
          Synchronisieren ({t.others.length})…
        </Button>
      )}
    </div>
  );
}

/** Copy/paste/sync/reset of develop settings for the selection ("Einstellungen übertragen"). */
export function TransferSection({ getCurrentRecipe, bare, extra }: { getCurrentRecipe: () => Promise<Recipe | null>; bare?: boolean; extra?: React.ReactNode }) {
  const t = useTransfer(getCurrentRecipe);
  const { n, others } = t;

  const content = (
    <>
      <p className="mb-2.5 text-[12px] leading-snug text-subtle">Bearbeitung eines Fotos auf andere übernehmen. Wirkt auf alle ausgewählten Fotos.</p>
      <div className="grid grid-cols-2 gap-1.5">
        <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} disabled={!t.canCopy} onClick={t.copy} title="⌘⇧C">
          Kopieren…
        </Button>
        <Button size="sm" icon={<ClipboardPaste className="size-3.5" />} disabled={!t.canPaste} onClick={t.paste} title="⌘⇧V">
          Einfügen{n > 1 ? ` (${n})` : ""}
        </Button>
        <Button
          size="sm"
          icon={<RefreshCcw className="size-3.5" />}
          disabled={!t.canCopy || !others.length}
          onClick={t.sync}
          className="col-span-2"
          title="Einstellungen des aktiven Fotos auf die übrige Auswahl übertragen"
        >
          Synchronisieren{others.length ? ` (${others.length})` : ""}…
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!n}
          className="col-span-2"
          onClick={() => {
            const ids = targets();
            if (ids.length > 1 && !confirm(`Bearbeitung von ${ids.length} Fotos zurücksetzen?`)) return;
            void resetMany(ids);
          }}
        >
          Zurücksetzen{n > 1 ? ` (${n})` : ""}
        </Button>
      </div>
      {extra}
      {t.dialogs}
    </>
  );
  if (bare) return <div className="px-4 py-3">{content}</div>;
  return (
    <Section title="Einstellungen übertragen" id="bulk">
      {content}
    </Section>
  );
}

/** Finalize the selection: explains what happens and opens the confirmation dialog. */
export function FinalizeSection({ bare }: { bare?: boolean }) {
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const n = selection.length || (current ? 1 : 0);
  const touch = useLayout() !== "desktop";
  const content = (
    <>
      <p className="text-[12px] leading-snug text-subtle">
        Macht aus der Bearbeitung ein fertiges JPEG in voller Auflösung und legt es als neues Foto in Immich ab. Das Original kommt danach in den
        Immich-Papierkorb (abschaltbar in den Einstellungen).
      </p>
      <Button variant="primary" size="md" className="mt-3 w-full" icon={<Send className="size-4" />} disabled={!n} onClick={() => openFinalize(targets())}>
        {n > 1 ? `${n} Fotos finalisieren` : "Foto finalisieren"}
      </Button>
      <Button variant="secondary" size="md" className="mt-2 w-full" icon={<Share2 className="size-4" />} disabled={!n} onClick={() => openShare(targets())}>
        {n > 1 ? `${n} Fotos teilen …` : "Foto teilen …"}
      </Button>
      <p className="mt-1.5 text-[11px] leading-snug text-subtle">Teilen erstellt nur eine Datei (JPEG, PNG, WebP, AVIF, TIFF), ohne Immich zu ändern.</p>
      <p className="mt-2 text-[11px] text-subtle">
        {touch
          ? "Mehrere Fotos: in der Bibliothek „Auswählen“ und antippen, mit Tastatur ⌘ bzw. Umschalt gedrückt halten und tippen."
          : n > 1
            ? `Gilt für alle ${n} ausgewählten Fotos.`
            : "Mehrere Fotos auswählen mit ⌘/Strg-Klick (einzeln) oder Umschalt-Klick (Bereich). Auch per Rechtsklick."}
      </p>
    </>
  );
  if (bare) return <div className="border-b border-line px-4 py-3">{content}</div>;
  return (
    <Section title="Finalisieren" id="finalize">
      {content}
    </Section>
  );
}

/** Applies a preset to the given photos (keeps the other groups of each photo). */
export async function applyPreset(p: Preset, ids: string[]) {
  const groups = presetGroups(p);
  await applyToMany(ids, p.recipe, groups);
  toast(ids.length === 1 ? `Preset „${p.name}“ angewendet` : `„${p.name}“ auf ${ids.length} Fotos angewendet`, "success");
}

export async function currentRecipeFromServer(): Promise<Recipe | null> {
  const id = getState().current;
  if (!id) return null;
  return (await fetchRecipes([id]))[id] ?? null;
}

export function Badge({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "accent" }) {
  return <span className={cn("rounded-md px-1.5 py-0.5 text-[10px] font-semibold", tone === "accent" ? "bg-accent-soft text-accent" : "bg-surface-3 text-muted")}>{children}</span>;
}

export { Wand2 };
