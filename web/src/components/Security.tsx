import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Fingerprint, KeyRound, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { api, type SecurityState } from "../lib/api";
import { addPasskey, deviceName, isAbort, passkeysSupported } from "../lib/passkey";
import { Button, Input, toast } from "./ui";

const H3 = ({ children }: { children: React.ReactNode }) => <h3 className="text-[12px] font-semibold tracking-wide text-subtle uppercase">{children}</h3>;

const fmtDate = (t: number) =>
  new Date(t).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  return (
    <div className="space-y-3 rounded-xl border border-warning/40 bg-warning-soft p-3">
      <p className="text-[12.5px] text-fg">
        <b>Wiederherstellungscodes</b> – jetzt sicher aufbewahren (z. B. im Passwort-Manager). Jeder Code funktioniert einmal, falls das Handy fehlt. Sie werden
        nur dieses eine Mal angezeigt.
      </p>
      <div data-copy={text} className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-bg/60 p-3 font-mono text-[13px] tabular-nums select-text sm:grid-cols-5">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          icon={<Copy className="size-3.5" />}
          onClick={() =>
            void navigator.clipboard?.writeText(text).then(
              () => toast("Codes kopiert", "success"),
              () => toast("Kopieren nicht möglich", "error"),
            )
          }
        >
          Kopieren
        </Button>
        <Button
          size="sm"
          onClick={() => {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob([`Immerse – Wiederherstellungscodes\n\n${text}\n`], {
                type: "text/plain",
              }),
            );
            a.download = "immerse-wiederherstellungscodes.txt";
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          Als Datei sichern
        </Button>
        <div className="flex-1" />
        <Button size="sm" variant="primary" onClick={onDone}>
          Gesichert
        </Button>
      </div>
    </div>
  );
}

/** Settings tab "Sicherheit": authenticator app (2FA), recovery codes, passkeys. */
export function SecuritySettings() {
  const qc = useQueryClient();
  const { data: sec } = useQuery({
    queryKey: ["security"],
    queryFn: () => api<SecurityState>("/api/me/security"),
  });
  const reload = () => void qc.invalidateQueries({ queryKey: ["security"] });
  const [setup, setSetup] = useState<{
    secret: string;
    qr: string;
    uri: string;
  } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pwFor, setPwFor] = useState<"disable" | "codes" | null>(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [pkName, setPkName] = useState(deviceName);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      if (!isAbort(e)) toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const startSetup = () => run(async () => setSetup(await api("/api/me/totp/setup", { method: "POST" })));
  const enable = () =>
    run(async () => {
      const r = await api<{ recoveryCodes: string[] }>("/api/me/totp/enable", {
        method: "POST",
        json: { code },
      });
      setSetup(null);
      setCode("");
      setCodes(r.recoveryCodes);
      reload();
      toast("Zwei-Faktor-Anmeldung ist an", "success");
    });
  const confirmPw = () =>
    run(async () => {
      if (pwFor === "disable") {
        await api("/api/me/totp/disable", {
          method: "POST",
          json: { password: pw },
        });
        toast("Zwei-Faktor-Anmeldung ist aus", "success");
      } else {
        const r = await api<{ recoveryCodes: string[] }>("/api/me/recovery-codes", { method: "POST", json: { password: pw } });
        setCodes(r.recoveryCodes);
      }
      setPw("");
      setPwFor(null);
      reload();
    });

  const pkOk = passkeysSupported();

  return (
    <div className="space-y-4">
      {/* ---- Passkeys ---- */}
      <H3>Passkeys (Face ID, Touch ID)</H3>
      <p className="text-[12px] text-subtle">
        Mit einem Passkey meldest du dich ohne Passwort an – per Face ID, Touch ID, Windows Hello oder Sicherheitsschlüssel. Ein Passkey ersetzt Passwort und
        Code. Er gilt für die Adresse, unter der du Immerse gerade geöffnet hast.
      </p>
      <div className="divide-y divide-line rounded-xl border border-line">
        {sec?.passkeys.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
            <Fingerprint className="size-4 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{p.name}</div>
              <div className="text-[11px] text-subtle">
                Angelegt {fmtDate(p.createdAt)}
                {p.lastUsedAt ? ` · zuletzt benutzt ${fmtDate(p.lastUsedAt)}` : ""}
              </div>
            </div>
            <Button
              size="xs"
              variant="ghost"
              icon={<Trash2 className="size-3.5" />}
              onClick={() =>
                confirm(`Passkey „${p.name}“ entfernen? Auf dem Gerät bleibt er gespeichert, funktioniert hier aber nicht mehr.`) &&
                void run(async () => {
                  await api(`/api/me/passkeys/${encodeURIComponent(p.id)}`, {
                    method: "DELETE",
                  });
                  reload();
                })
              }
            >
              Entfernen
            </Button>
          </div>
        ))}
        {sec && !sec.passkeys.length && <p className="px-3 py-2.5 text-[12.5px] text-subtle">Noch kein Passkey.</p>}
      </div>
      {pkOk ? (
        <div className="flex gap-2">
          <Input value={pkName} onChange={(e) => setPkName(e.target.value)} placeholder="Name, z. B. iPad" />
          <Button
            className="shrink-0"
            variant="primary"
            loading={busy}
            icon={<Fingerprint className="size-4" />}
            onClick={() =>
              void run(async () => {
                await addPasskey(pkName);
                reload();
                toast("Passkey hinzugefügt", "success");
              })
            }
          >
            Passkey hinzufügen
          </Button>
        </div>
      ) : (
        <p className="rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-muted">
          Passkeys gehen nur über eine sichere Adresse (HTTPS). Öffne Immerse dafür über deine öffentliche Adresse statt über die IP im Heimnetz.
        </p>
      )}

      {/* ---- Authenticator app ---- */}
      <H3>Zwei-Faktor-Anmeldung (Authenticator-App)</H3>
      {codes && <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />}

      {sec?.totp && !codes && (
        <div className="space-y-3">
          <div className="flex items-center gap-3 rounded-xl bg-success-soft px-3 py-2.5 text-[13px]">
            <ShieldCheck className="size-5 text-success" />
            <div className="flex-1">
              <div className="font-semibold text-fg">Aktiv</div>
              <div className="text-[11.5px] text-muted">
                Nach dem Passwort fragt Immerse nach dem Code aus der App. {sec.recoveryLeft} Wiederherstellungscodes übrig.
              </div>
            </div>
          </div>
          {pwFor ? (
            <div className="flex gap-2">
              <Input
                autoFocus
                type="password"
                autoComplete="current-password"
                placeholder="Passwort zur Bestätigung"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && pw && void confirmPw()}
              />
              <Button className="shrink-0" variant={pwFor === "disable" ? "danger" : "primary"} loading={busy} disabled={!pw} onClick={() => void confirmPw()}>
                {pwFor === "disable" ? "Ausschalten" : "Neue Codes"}
              </Button>
              <Button className="shrink-0" variant="ghost" onClick={() => (setPwFor(null), setPw(""))}>
                Abbrechen
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={<KeyRound className="size-3.5" />} onClick={() => setPwFor("codes")}>
                Neue Wiederherstellungscodes
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPwFor("disable")}>
                Ausschalten
              </Button>
            </div>
          )}
        </div>
      )}

      {sec && !sec.totp && !setup && !codes && (
        <div className="space-y-2">
          <p className="text-[12px] text-subtle">
            Zusätzlich zum Passwort ein 6-stelliger Code aus einer Authenticator-App (z. B. Apple Passwörter, 1Password, Google Authenticator, Aegis).
          </p>
          <Button size="sm" variant="primary" loading={busy} icon={<Smartphone className="size-4" />} onClick={() => void startSetup()}>
            Einrichten
          </Button>
        </div>
      )}

      {setup && (
        <div className="space-y-3 rounded-xl border border-line bg-surface-2/60 p-3">
          <p className="text-[12.5px] text-muted">
            1. QR-Code mit der Authenticator-App scannen – am iPhone/iPad direkt auf den Link tippen.
            <br />
            2. Den 6-stelligen Code aus der App eingeben.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <div className="size-40 shrink-0 rounded-xl bg-white p-2 [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: setup.qr }} />
            <div className="min-w-0 flex-1 space-y-2 text-[12px]">
              <a href={setup.uri} className="text-accent hover:underline">
                In Authenticator-App öffnen
              </a>
              <div className="text-subtle">Oder Schlüssel von Hand eingeben:</div>
              <div data-copy={setup.secret} className="font-mono text-[12.5px] break-all text-fg select-all">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</div>
            </div>
          </div>
          <div className="flex gap-2">
            <Input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && code.replace(/\s/g, "").length === 6 && void enable()}
            />
            <Button className="shrink-0" variant="primary" loading={busy} disabled={code.replace(/\s/g, "").length !== 6} onClick={() => void enable()}>
              Bestätigen
            </Button>
            <Button className="shrink-0" variant="ghost" onClick={() => (setSetup(null), setCode(""))}>
              Abbrechen
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
