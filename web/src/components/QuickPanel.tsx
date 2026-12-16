/**
 * Bulk editing tools shared by Library (right panel) and Develop (left panel):
 * presets, copy/paste, sync, reset, finalize.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCopy, ClipboardPaste, Pencil, Plus, RefreshCcw, Send, Trash2, Wand2 } from "lucide-react";
import { onMenu } from "./Menu";
import { api, type LibAsset, type Preset } from "../lib/api";
import { applyToMany, copySettings, fetchRecipes, pasteSettings, resetMany } from "../lib/actions";
import { GROUPS, type Group, type Recipe } from "../lib/engine/recipe";
import { getState, targets, useApp } from "../lib/store";
import { FinalizeDialog, GroupDialog } from "./dialogs";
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

export function BulkSection({ getCurrentRecipe }: { getCurrentRecipe: () => Promise<Recipe | null> }) {
  const selection = useApp((s) => s.selection);
  const current = useApp((s) => s.current);
  const clipboard = useApp((s) => s.clipboard);
  const assets = useApp((s) => s.assets);
  const [copyOpen, setCopyOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [finalOpen, setFinalOpen] = useState(false);
  const [finalAssets, setFinalAssets] = useState<LibAsset[]>([]);
  const n = selection.length || (current ? 1 : 0);
  const others = selection.filter((id) => id !== current);

  return (
    <Section title="Einstellungen übertragen" id="bulk">
      <div className="grid grid-cols-2 gap-1.5">
        <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} disabled={!current} onClick={() => setCopyOpen(true)} title="⌘⇧C">
          Kopieren…
        </Button>
        <Button size="sm" icon={<ClipboardPaste className="size-3.5" />} disabled={!clipboard || !n} onClick={() => void pasteSettings(targets())} title="⌘⇧V">
          Einfügen{n > 1 ? ` (${n})` : ""}
        </Button>
        <Button
          size="sm"
          icon={<RefreshCcw className="size-3.5" />}
          disabled={!current || !others.length}
          onClick={() => setSyncOpen(true)}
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
            const t = targets();
            if (t.length > 1 && !confirm(`Bearbeitung von ${t.length} Fotos zurücksetzen?`)) return;
            void resetMany(t);
          }}
        >
          Zurücksetzen{n > 1 ? ` (${n})` : ""}
        </Button>
      </div>
      {!selection.length && <p className="mt-2 text-[11px] text-subtle">Mehrere Fotos auswählen mit ⌘/Strg- oder Shift-Klick.</p>}

      <Button
        variant="primary"
        size="md"
        className="mt-3 w-full"
        icon={<Send className="size-4" />}
        disabled={!n}
        onClick={() => {
          const ids = new Set(targets());
          setFinalAssets(assets.filter((a) => ids.has(a.id)));
          setFinalOpen(true);
        }}
      >
        Finalisieren{n > 1 ? ` (${n})` : ""}
      </Button>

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
      <FinalizeDialog open={finalOpen} assets={finalAssets} onClose={() => setFinalOpen(false)} />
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
