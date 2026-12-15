import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, CircleAlert, Loader2, Server } from "lucide-react";
import { api, type Job, type LibAsset, type Settings, type Status } from "../lib/api";
import { clearFinished, finalize, useFinalQueue } from "../lib/actions";
import { GROUPS, GROUP_LABEL, LOCAL_GROUPS, type Group } from "../lib/engine/recipe";
import { Button, Checkbox, cn, Field, Input, Modal, Toggle, toast } from "./ui";

/** Lightroom's "Einstellungen kopieren/synchronisieren" dialog: pick the groups. */
export function GroupDialog({
  open,
  title,
  action,
  onClose,
  onConfirm,
  initial,
}: {
  open: boolean;
  title: string;
  action: string;
  onClose: () => void;
  onConfirm: (groups: Group[]) => void;
  initial?: Group[];
}) {
  const [groups, setGroups] = useState<Group[]>(initial ?? GROUPS.filter((g) => !LOCAL_GROUPS.includes(g)));
  useEffect(() => {
    if (open && initial) setGroups(initial);
  }, [open, initial]);
  const toggle = (g: Group, v: boolean) => setGroups((x) => (v ? [...x, g] : x.filter((y) => y !== g)));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!groups.length} onClick={() => onConfirm(GROUPS.filter((g) => groups.includes(g)))}>
            {action}
          </Button>
        </>
      }
    >
      <div className="mb-2 flex gap-2">
        <Button size="xs" variant="ghost" onClick={() => setGroups([...GROUPS])}>
          Alle
        </Button>
        <Button size="xs" variant="ghost" onClick={() => setGroups([])}>
          Keine
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-x-4">
        {GROUPS.map((g) => (
          <Checkbox key={g} checked={groups.includes(g)} onChange={(v) => toggle(g, v)} label={GROUP_LABEL[g]} />
        ))}
      </div>
      <p className="mt-3 text-[12px] text-subtle">Zuschnitt und Bereichsreparatur passen meist nur zu einem Foto und sind deshalb standardmäßig aus.</p>
    </Modal>
  );
}

export function FinalizeDialog({ open, assets, onClose }: { open: boolean; assets: LibAsset[]; onClose: () => void }) {
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: () => api<Settings>("/api/settings"), enabled: open });
  const raws = assets.filter((a) => a.raw).length;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={assets.length === 1 ? "Foto finalisieren" : `${assets.length} Fotos finalisieren`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              finalize(assets);
              onClose();
            }}
          >
            Finalisieren
          </Button>
        </>
      }
    >
      <ul className="space-y-2 text-[13px] text-muted">
        <li>• Rendert jedes Foto in voller Auflösung als JPEG (Qualität {settings?.jpegQuality ?? "…"}).</li>
        <li>• Übernimmt EXIF, Aufnahmedatum, Alben, Favorit und Bewertung.</li>
        <li>• Lädt das JPEG als neues Foto in Immich hoch.</li>
        {settings?.trashOriginal ? (
          <li className="text-warning">
            • Verschiebt {raws ? `${raws === assets.length ? "die" : `${raws}`} RAW-Datei${raws === 1 ? "" : "en"}` : "das Original"} danach in den Immich-Papierkorb.
            Erst wenn der Papierkorb geleert wird, ist es endgültig weg.
          </li>
        ) : (
          <li>• Das Original bleibt in Immich (Einstellung „Original in den Papierkorb“ ist aus).</li>
        )}
      </ul>
      <p className="mt-4 flex items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-[12px] text-warning">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        Das Rendern läuft in diesem Browserfenster. Bitte offen lassen, bis alle Fotos an den Server übergeben sind.
      </p>
    </Modal>
  );
}

/** Progress of the finalize queue (browser rendering + server jobs). */
export function JobsPanel() {
  const items = useFinalQueue();
  const qc = useQueryClient();
  const active = items.some((i) => i.state === "wait" || i.state === "render");
  const sent = items.some((i) => i.state === "sent");
  const { data: jobs } = useQuery({
    queryKey: ["jobs"],
    queryFn: () => api<Job[]>("/api/finalize/jobs"),
    refetchInterval: sent || active ? 1500 : false,
    enabled: items.length > 0,
  });
  const [open, setOpen] = useState(true);
  const byAsset = new Map((jobs ?? []).map((j) => [j.assetId, j]));
  const doneIds = items.filter((i) => byAsset.get(i.id)?.state === "done").map((i) => i.id);
  useEffect(() => {
    if (doneIds.length) {
      void qc.invalidateQueries({ queryKey: ["assets"] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneIds.join(",")]);
  if (!items.length) return null;
  const finished = items.filter((i) => i.state === "error" || byAsset.get(i.id)?.state === "done" || byAsset.get(i.id)?.state === "error").length;
  return (
    <div className="glass fixed right-4 bottom-28 z-40 w-80 rounded-2xl border border-line shadow-float">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13px] font-semibold">
        {finished < items.length ? <Loader2 className="size-4 animate-spin text-accent" /> : <CheckCircle2 className="size-4 text-success" />}
        Finalisieren {finished}/{items.length}
      </button>
      {open && (
        <div className="scroll-thin max-h-64 overflow-y-auto border-t border-line px-2 py-2">
          {items.map((i) => {
            const j = byAsset.get(i.id);
            const state = i.state === "error" ? "error" : j?.state === "done" ? "done" : j?.state === "error" ? "error" : "busy";
            const text = i.state === "error" ? i.error : j ? (j.state === "error" ? j.error : j.step) : i.step;
            return (
              <div key={i.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-[12px]">
                {state === "done" ? (
                  <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
                ) : state === "error" ? (
                  <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" />
                ) : i.state === "sent" ? (
                  <Server className="mt-0.5 size-3.5 shrink-0 text-accent" />
                ) : (
                  <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted" />
                )}
                <div className="min-w-0">
                  <div className="truncate font-medium">{i.name}</div>
                  <div className={cn("truncate", state === "error" ? "text-danger" : "text-subtle")} title={text}>
                    {text}
                  </div>
                </div>
              </div>
            );
          })}
          {!active && (
            <div className="px-2 pt-1">
              <Button size="xs" variant="ghost" onClick={clearFinished}>
                Liste leeren
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: () => api<Settings>("/api/settings"), enabled: open });
  const { data: status, refetch, isFetching } = useQuery({ queryKey: ["status"], queryFn: () => api<Status>("/api/status"), enabled: open });
  const [form, setForm] = useState({ immichUrl: "", immichPublicUrl: "", apiKey: "", jpegQuality: 92, trashOriginal: true });
  const [pw, setPw] = useState({ current: "", next: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (settings)
      setForm({
        immichUrl: settings.immichUrl,
        immichPublicUrl: settings.immichPublicUrl,
        apiKey: "",
        jpegQuality: settings.jpegQuality,
        trashOriginal: settings.trashOriginal,
      });
  }, [settings]);
  const save = async () => {
    setSaving(true);
    try {
      await api("/api/settings", { method: "PUT", json: form });
      await qc.invalidateQueries();
      await refetch();
      toast("Gespeichert", "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };
  const changePw = async () => {
    try {
      await api("/api/auth/password", { method: "POST", json: { current: pw.current, password: pw.next } });
      setPw({ current: "", next: "" });
      toast("Passwort geändert", "success");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Einstellungen"
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Schließen
          </Button>
          <Button variant="primary" loading={saving} onClick={save}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <h3 className="text-[12px] font-semibold tracking-wide text-subtle uppercase">Immich</h3>
        <Field label="Interne Adresse" hint="So erreicht der Immerse-Server Immich, z. B. http://192.168.178.174:2283">
          <Input value={form.immichUrl} onChange={(e) => setForm({ ...form, immichUrl: e.target.value })} placeholder="http://192.168.178.174:2283" />
        </Field>
        <Field label="Öffentliche Adresse (optional)" hint="Für „In Immich öffnen“, z. B. https://immich.vonometzinski.de">
          <Input value={form.immichPublicUrl} onChange={(e) => setForm({ ...form, immichPublicUrl: e.target.value })} placeholder="https://…" />
        </Field>
        <Field
          label="API-Schlüssel"
          hint="In Immich unter Kontoeinstellungen → API-Schlüssel anlegen. Rechte: Alles (oder mindestens asset.*, album.read, albumAsset.create, timeline.read, user.read, server.about)."
        >
          <Input
            type="password"
            value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
            placeholder={settings?.hasApiKey ? "•••••••• (gespeichert – leer lassen zum Behalten)" : "Schlüssel einfügen"}
          />
        </Field>
        <div className={cn("flex items-center gap-2 rounded-xl px-3 py-2 text-[12px]", status?.ok ? "bg-success-soft text-success" : "bg-surface-2 text-muted")}>
          {isFetching ? <Loader2 className="size-4 animate-spin" /> : status?.ok ? <CheckCircle2 className="size-4" /> : <CircleAlert className="size-4" />}
          {status?.ok
            ? `Verbunden mit Immich ${status.version} als ${status.user}`
            : status?.configured
              ? `Keine Verbindung: ${status.error}`
              : "Noch nicht eingerichtet"}
        </div>

        <h3 className="pt-2 text-[12px] font-semibold tracking-wide text-subtle uppercase">Finalisieren</h3>
        <Field label={`JPEG-Qualität: ${form.jpegQuality}`}>
          <input
            type="range"
            className="lr"
            min={70}
            max={100}
            value={form.jpegQuality}
            onChange={(e) => setForm({ ...form, jpegQuality: Number(e.target.value) })}
          />
        </Field>
        <Toggle
          checked={form.trashOriginal}
          onChange={(v) => setForm({ ...form, trashOriginal: v })}
          label="Original (RAW) nach dem Finalisieren in den Immich-Papierkorb verschieben"
        />
        {status?.cache && (
          <p className="text-[12px] text-subtle">
            Zwischenspeicher für entwickelte RAWs: {(status.cache.bytes / 1024 ** 3).toFixed(1)} von {(status.cache.limit / 1024 ** 3).toFixed(0)} GB
          </p>
        )}

        <h3 className="pt-2 text-[12px] font-semibold tracking-wide text-subtle uppercase">Passwort ändern</h3>
        <div className="grid grid-cols-2 gap-2">
          <Input type="password" placeholder="Aktuelles Passwort" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          <Input type="password" placeholder="Neues Passwort" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        </div>
        <div className="flex justify-between">
          <Button size="sm" disabled={!pw.current || pw.next.length < 8} onClick={changePw}>
            Passwort ändern
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              await api("/api/auth/logout", { method: "POST" });
              location.reload();
            }}
          >
            Abmelden
          </Button>
        </div>
      </div>
    </Modal>
  );
}
