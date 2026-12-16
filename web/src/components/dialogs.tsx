import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, CircleAlert, Loader2, Server } from "lucide-react";
import { api, type AuthState, type Job, type LibAsset, type Settings, type Status, type User, type UserListItem } from "../lib/api";
import { clearFinished, finalize, useFinalQueue } from "../lib/actions";
import { GROUPS, GROUP_LABEL, LOCAL_GROUPS, type Group } from "../lib/engine/recipe";
import { Button, Checkbox, cn, Field, Input, Modal, Toggle, toast } from "./ui";
import { SecuritySettings } from "./Security";
import { extLeft, extStatus } from "../lib/ai";
import { useApp } from "../lib/store";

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

// ---- Finalize: opened from the panel button or the photo context menu ----------------------

const finalOpeners = new Set<(ids: string[]) => void>();
/** Opens the finalize dialog for these photos (from anywhere: panel, context menu). */
export function openFinalize(ids: string[]) {
  for (const o of finalOpeners) o(ids);
}

/** Mounted once in App, shows the finalize dialog when openFinalize is called. */
export function FinalizeHost() {
  const [ids, setIds] = useState<string[] | null>(null);
  const assets = useApp((s) => s.assets);
  useEffect(() => {
    const o = (x: string[]) => setIds(x);
    finalOpeners.add(o);
    return () => void finalOpeners.delete(o);
  }, []);
  const set = new Set(ids ?? []);
  const list = assets.filter((a) => set.has(a.id));
  return <FinalizeDialog open={!!ids && list.length > 0} assets={list} onClose={() => setIds(null)} />;
}

export function FinalizeDialog({ open, assets, onClose }: { open: boolean; assets: LibAsset[]; onClose: () => void }) {
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api<Settings>("/api/settings"),
    enabled: open,
  });
  const raws = assets.filter((a) => a.raw).length;
  const plain = assets.filter((a) => !a.edited).length;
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
            • Verschiebt {raws ? `${raws === assets.length ? "die" : `${raws}`} RAW-Datei${raws === 1 ? "" : "en"}` : "das Original"} danach in den
            Immich-Papierkorb. Erst wenn der Papierkorb geleert wird, ist es endgültig weg.
          </li>
        ) : (
          <li>• Das Original bleibt in Immich (Einstellung „Original in den Papierkorb“ ist aus).</li>
        )}
      </ul>
      {plain > 0 && (
        <p className="mt-3 text-[12px] text-subtle">
          {plain === assets.length
            ? assets.length === 1
              ? "Dieses Foto ist noch nicht bearbeitet und wird unverändert als JPEG gespeichert."
              : "Diese Fotos sind noch nicht bearbeitet und werden unverändert als JPEG gespeichert."
            : `${plain} der Fotos ${plain === 1 ? "ist" : "sind"} noch nicht bearbeitet und ${plain === 1 ? "wird" : "werden"} unverändert als JPEG gespeichert.`}
        </p>
      )}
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

type Tab = "immich" | "ai" | "account" | "security" | "users";

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: auth } = useQuery({
    queryKey: ["auth"],
    queryFn: () => api<AuthState>("/api/auth/state"),
    staleTime: Infinity,
  });
  const [tab, setTab] = useState<Tab>("immich");
  const isAdmin = !!auth?.user?.isAdmin;
  const tabs: [Tab, string][] = [
    ["immich", "Immich"],
    ["ai", "KI"],
    ["account", "Konto"],
    ["security", "Sicherheit"],
    ...(isAdmin ? ([["users", "Benutzer"]] as [Tab, string][]) : []),
  ];
  return (
    <Modal open={open} onClose={onClose} title="Einstellungen" wide>
      <div className="mb-4 flex gap-1 rounded-xl bg-surface-2/70 p-1">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={cn(
              "flex-1 rounded-lg px-3 py-1 text-[13px] font-semibold transition",
              tab === id ? "bg-surface-3 text-fg shadow-card" : "text-muted hover:text-fg",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "immich" && <ImmichSettings open={open} />}
      {tab === "ai" && <ExternalAiSettings />}
      {tab === "account" && <AccountSettings user={auth?.user ?? null} />}
      {tab === "security" && <SecuritySettings />}
      {tab === "users" && isAdmin && <UserAdmin me={auth?.user?.id ?? 0} />}
    </Modal>
  );
}

const H3 = ({ children, first }: { children: React.ReactNode; first?: boolean }) => (
  <h3 className={cn("text-[12px] font-semibold tracking-wide text-subtle uppercase", !first && "pt-2")}>{children}</h3>
);

function ImmichSettings({ open }: { open: boolean }) {
  const qc = useQueryClient();
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => api<Settings>("/api/settings"),
    enabled: open,
  });
  const {
    data: status,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["status"],
    queryFn: () => api<Status>("/api/status"),
    enabled: open,
  });
  const [form, setForm] = useState({
    immichUrl: "",
    immichLocalUrl: "",
    apiKey: "",
    jpegQuality: 92,
    trashOriginal: true,
  });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (settings)
      setForm({
        immichUrl: settings.immichUrl,
        immichLocalUrl: settings.immichLocalUrl,
        apiKey: "",
        jpegQuality: settings.jpegQuality,
        trashOriginal: settings.trashOriginal,
      });
  }, [settings]);
  const save = async (extra: Record<string, unknown> = {}) => {
    setSaving(true);
    try {
      await api("/api/settings", {
        method: "PUT",
        json: { ...form, ...extra },
      });
      await qc.invalidateQueries();
      await refetch();
      setForm((f) => ({ ...f, apiKey: "" }));
      toast("Gespeichert", "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };
  const canSave = !!form.immichUrl.trim() && (!!form.apiKey.trim() || !!settings?.hasApiKey);
  return (
    <div className="space-y-4">
      <H3 first>Immich verbinden</H3>
      <Field label="Immich-Adresse" hint="Die Adresse, unter der du Immich im Browser öffnest, z. B. https://fotos.example.com">
        <Input value={form.immichUrl} onChange={(e) => setForm({ ...form, immichUrl: e.target.value })} placeholder="https://fotos.example.com" />
      </Field>
      <Field
        label="Lokale Adresse (optional)"
        hint="Wenn Immerse und Immich im selben Netz laufen, z. B. http://192.168.1.20:2283. Immerse nimmt dann diese Adresse und sonst die öffentliche."
      >
        <Input value={form.immichLocalUrl} onChange={(e) => setForm({ ...form, immichLocalUrl: e.target.value })} placeholder="http://192.168.1.20:2283" />
      </Field>
      <Field label="API-Schlüssel" hint="In Immich: Kontoeinstellungen → API-Schlüssel → Neuer API-Schlüssel, Berechtigung „Alle“.">
        <Input
          type="password"
          autoComplete="off"
          value={form.apiKey}
          onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          placeholder={settings?.hasApiKey ? "•••••••• (gespeichert, leer lassen zum Behalten)" : "Schlüssel einfügen"}
        />
      </Field>
      <div className={cn("flex items-center gap-2 rounded-xl px-3 py-2 text-[12px]", status?.ok ? "bg-success-soft text-success" : "bg-surface-2 text-muted")}>
        {isFetching ? <Loader2 className="size-4 animate-spin" /> : status?.ok ? <CheckCircle2 className="size-4" /> : <CircleAlert className="size-4" />}
        {status?.ok
          ? `Verbunden mit Immich ${status.version} als ${status.user} (${status.via === "local" ? "lokale Adresse" : "öffentliche Adresse"})`
          : status?.configured
            ? `Keine Verbindung: ${status.error}`
            : "Noch nicht verbunden"}
      </div>

      <H3>Finalisieren</H3>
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
          Zwischenspeicher für entwickelte RAWs (für alle Benutzer): {(status.cache.bytes / 1024 ** 3).toFixed(1)} von{" "}
          {(status.cache.limit / 1024 ** 3).toFixed(0)} GB
        </p>
      )}

      <div className="flex justify-between gap-2 border-t border-line pt-3">
        {settings?.hasApiKey ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => confirm("Verbindung zu Immich trennen? Der API-Schlüssel wird gelöscht.") && void save({ disconnect: true })}
          >
            Verbindung trennen
          </Button>
        ) : (
          <span />
        )}
        <Button variant="primary" loading={saving} disabled={!canSave} onClick={() => void save()}>
          Speichern
        </Button>
      </div>
    </div>
  );
}

function ExternalAiSettings() {
  const qc = useQueryClient();
  const { data: ext, isFetching } = useQuery({ queryKey: ["ext-status"], queryFn: extStatus });
  const [keys, setKeys] = useState({ fal: "", elevenlabs: "" });
  const [saving, setSaving] = useState(false);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setSaving(true);
    try {
      await fn();
      setKeys({ fal: "", elevenlabs: "" });
      await qc.invalidateQueries({ queryKey: ["ext-status"] });
      toast(done, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };
  const left = extLeft(ext);
  const provider = (p: "fal" | "elevenlabs", label: string, hint: string, has?: boolean) => (
    <div className="space-y-2">
      <Field label={`${label} – API-Schlüssel`} hint={hint}>
        <Input
          type="password"
          autoComplete="off"
          value={keys[p]}
          onChange={(e) => setKeys({ ...keys, [p]: e.target.value })}
          placeholder={has ? "•••••••• (gespeichert, leer lassen zum Behalten)" : "Schlüssel einfügen"}
        />
      </Field>
      <div className="flex justify-end gap-2">
        {has && (
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() =>
              confirm(`${label} trennen? Der Schlüssel wird gelöscht.`) && void run(() => api(`/api/ext/key?provider=${p}`, { method: "DELETE" }), "Getrennt")
            }
          >
            Trennen
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          loading={saving}
          disabled={!keys[p].trim()}
          onClick={() => void run(() => api("/api/ext/key", { method: "PUT", json: { provider: p, key: keys[p] } }), "Verbunden")}
        >
          Speichern
        </Button>
      </div>
    </div>
  );
  return (
    <div className="space-y-4">
      <H3 first>Externe KI</H3>
      <p className="text-[12px] text-muted">
        Zusätzlich zur lokalen KI kann das Werkzeug „KI“ Flächen über dein eigenes Konto bei einem KI-Dienst füllen. Bezahlt wird dort pro Edit. Ist fal.ai
        eingetragen, nimmt Immerse fal.ai.
      </p>
      {ext?.configured && (
        <div className={cn("flex items-center gap-2 rounded-xl px-3 py-2 text-[12px]", left ? "bg-success-soft text-success" : "bg-surface-2 text-muted")}>
          {isFetching ? <Loader2 className="size-4 animate-spin" /> : left ? <CheckCircle2 className="size-4" /> : <CircleAlert className="size-4" />}
          {ext.error
            ? `${ext.provider}: ${ext.error}`
            : `Aktiv: ${ext.provider}` +
              (left ? ` · Guthaben ${left}` : " · Guthaben unbekannt (Schlüssel ohne Leserecht)") +
              (ext.credits?.reset ? ` · neu ab ${new Date(ext.credits.reset * 1000).toLocaleDateString("de-DE")}` : "") +
              (ext.lastCost ? ` · letzter Edit ${ext.lastCost.replace(" USD", " $")}` : "")}
        </div>
      )}
      {provider(
        "fal",
        "fal.ai (Flux)",
        "fal.ai → Dashboard → Keys → Add key (fürs Guthaben mit Leserecht für Billing). Entfernen (Flux Erase) kostet etwa 3–4 Cent, mit Wunsch-Text (Flux Fill) bis 10 Cent.",
        ext?.hasFal,
      )}
      {provider(
        "elevenlabs",
        "ElevenLabs",
        "Braucht ein Pro-Abo. ElevenLabs → Developers → API Keys, Rechte „Bildgenerierung“ und „User: Lesen“.",
        ext?.hasElevenlabs,
      )}
      <p className="text-[12px] text-subtle">
        Datenschutz: Gesendet wird nur ein Ausschnitt um die markierte Stelle samt Maske, ohne EXIF- und GPS-Daten. Die Schlüssel bleiben auf deinem Server und
        werden nie an den Browser geschickt.
      </p>
    </div>
  );
}

function AccountSettings({ user }: { user: User | null }) {
  const [pw, setPw] = useState({ current: "", next: "", next2: "" });
  const changePw = async () => {
    if (pw.next !== pw.next2) return toast("Die neuen Passwörter stimmen nicht überein", "error");
    try {
      await api("/api/auth/password", {
        method: "POST",
        json: { current: pw.current, password: pw.next },
      });
      setPw({ current: "", next: "", next2: "" });
      toast("Passwort geändert, andere Geräte sind abgemeldet", "success");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  return (
    <div className="space-y-4">
      <H3 first>Angemeldet</H3>
      <div className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2.5">
        <div className="text-[13px]">
          <span className="font-semibold">{user?.username}</span>
          {user?.isAdmin && <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] text-accent">Administrator</span>}
        </div>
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

      <H3>Passwort ändern</H3>
      <Input
        type="password"
        autoComplete="current-password"
        placeholder="Aktuelles Passwort"
        value={pw.current}
        onChange={(e) => setPw({ ...pw, current: e.target.value })}
      />
      <div className="grid grid-cols-2 gap-2">
        <Input
          type="password"
          autoComplete="new-password"
          placeholder="Neues Passwort"
          value={pw.next}
          onChange={(e) => setPw({ ...pw, next: e.target.value })}
        />
        <Input
          type="password"
          autoComplete="new-password"
          placeholder="Wiederholen"
          value={pw.next2}
          onChange={(e) => setPw({ ...pw, next2: e.target.value })}
        />
      </div>
      <Button size="sm" disabled={!pw.current || pw.next.length < 8 || !pw.next2} onClick={changePw}>
        Passwort ändern
      </Button>
    </div>
  );
}

function UserAdmin({ me }: { me: number }) {
  const qc = useQueryClient();
  const { data: users } = useQuery({
    queryKey: ["users"],
    queryFn: () => api<UserListItem[]>("/api/users"),
  });
  const [form, setForm] = useState({
    username: "",
    password: "",
    isAdmin: false,
  });
  const [busy, setBusy] = useState(false);
  const reload = () => qc.invalidateQueries({ queryKey: ["users"] });
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      await reload();
      toast(ok, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const add = async () => {
    setBusy(true);
    await run(() => api("/api/users", { method: "POST", json: form }), `${form.username} angelegt`);
    setForm({ username: "", password: "", isAdmin: false });
    setBusy(false);
  };
  return (
    <div className="space-y-4">
      <H3 first>Benutzer</H3>
      <p className="text-[12px] text-subtle">Jeder Benutzer verbindet sein eigenes Immich-Konto und hat eigene Bearbeitungen und Presets.</p>
      <div className="divide-y divide-line rounded-xl border border-line">
        {users?.map((u) => (
          <div key={u.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
            <span className="font-semibold">{u.username}</span>
            {u.isAdmin && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] text-accent">Admin</span>}
            <span className="text-[11px] text-subtle">
              {u.immich ? "Immich verbunden" : "Immich nicht verbunden"}
              {u.twoFactor ? " · 2FA" : ""}
              {u.passkeys ? ` · ${u.passkeys} Passkey${u.passkeys > 1 ? "s" : ""}` : ""}
            </span>
            <div className="flex-1" />
            {(u.twoFactor || u.passkeys > 0) && (
              <Button
                size="xs"
                variant="ghost"
                title="Wenn das Handy verloren ist: Zwei-Faktor ausschalten und alle Passkeys entfernen"
                onClick={() =>
                  confirm(`Zwei-Faktor und Passkeys von ${u.username} zurücksetzen? Danach reicht das Passwort zum Anmelden.`) &&
                  void run(
                    () =>
                      api(`/api/users/${u.id}`, {
                        method: "PUT",
                        json: { resetSecurity: true },
                      }),
                    "Zwei-Faktor und Passkeys zurückgesetzt",
                  )
                }
              >
                2FA zurücksetzen
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                const pw = prompt(`Neues Passwort für ${u.username} (mindestens 8 Zeichen):`);
                if (pw)
                  void run(
                    () =>
                      api(`/api/users/${u.id}`, {
                        method: "PUT",
                        json: { password: pw },
                      }),
                    "Passwort gesetzt",
                  );
              }}
            >
              Passwort
            </Button>
            {u.id !== me && (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    void run(
                      () =>
                        api(`/api/users/${u.id}`, {
                          method: "PUT",
                          json: { isAdmin: !u.isAdmin },
                        }),
                      "Gespeichert",
                    )
                  }
                >
                  {u.isAdmin ? "Admin entziehen" : "Zum Admin machen"}
                </Button>
                <Button
                  size="xs"
                  variant="danger"
                  onClick={() =>
                    confirm(`${u.username} löschen? Bearbeitungen und Presets dieses Benutzers gehen verloren. Fotos in Immich bleiben unberührt.`) &&
                    void run(() => api(`/api/users/${u.id}`, { method: "DELETE" }), `${u.username} gelöscht`)
                  }
                >
                  Löschen
                </Button>
              </>
            )}
          </div>
        ))}
      </div>

      <H3>Benutzer anlegen</H3>
      <div className="grid grid-cols-2 gap-2">
        <Input autoComplete="off" placeholder="Benutzername" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
        <Input
          type="password"
          autoComplete="new-password"
          placeholder="Passwort (min. 8 Zeichen)"
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
        />
      </div>
      <div className="flex items-center justify-between">
        <Toggle checked={form.isAdmin} onChange={(v) => setForm({ ...form, isAdmin: v })} label="Administrator" />
        <Button size="sm" variant="primary" loading={busy} disabled={form.username.trim().length < 2 || form.password.length < 8} onClick={add}>
          Anlegen
        </Button>
      </div>
    </div>
  );
}
