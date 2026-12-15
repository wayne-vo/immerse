import { useState } from "react";
import { api } from "../lib/api";
import { Button, Input } from "../components/ui";

export function Logo({ size = 28 }: { size?: number }) {
  return <img src="/icons/favicon.svg" width={size} height={size} alt="" className="rounded-[9px]" />;
}

/** Sign-in, or – on a fresh installation – creating the admin account. */
export function Login({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    if (setup && pw !== pw2) return setErr("Die Passwörter stimmen nicht überein.");
    setBusy(true);
    try {
      await api(setup ? "/api/auth/setup" : "/api/auth/login", { method: "POST", json: { username: name, password: pw } });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ready = name.trim().length >= (setup ? 2 : 1) && pw.length >= (setup ? 8 : 1) && (!setup || pw2.length >= 8);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <form onSubmit={submit} className="animate-fade-up w-full max-w-sm rounded-3xl border border-line bg-surface/80 p-7 shadow-float">
        <div className="mb-6 flex items-center gap-3">
          <Logo size={40} />
          <div>
            <h1 className="font-display text-xl font-bold">
              <span className="text-gradient">Immerse</span>
            </h1>
            <p className="text-[12px] text-muted">RAW-Entwicklung für Immich</p>
          </div>
        </div>
        <div className="space-y-3">
          {setup && (
            <p className="text-[13px] text-muted">
              Willkommen! Lege das Administrator-Konto an. Danach verbindest du in den Einstellungen dein Immich und kannst weitere Benutzer anlegen.
            </p>
          )}
          <Input
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Benutzername"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input
            type="password"
            autoComplete={setup ? "new-password" : "current-password"}
            placeholder="Passwort"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
          {setup && <Input type="password" autoComplete="new-password" placeholder="Passwort wiederholen" value={pw2} onChange={(e) => setPw2(e.target.value)} />}
          {err && <p className="text-[12px] text-danger">{err}</p>}
          <Button variant="primary" className="w-full" loading={busy} disabled={!ready}>
            {setup ? "Admin-Konto anlegen" : "Anmelden"}
          </Button>
          {setup && <p className="text-[11px] text-subtle">Passwort mit mindestens 8 Zeichen.</p>}
        </div>
      </form>
    </div>
  );
}
