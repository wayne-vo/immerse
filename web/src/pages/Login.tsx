import { useState } from "react";
import { api } from "../lib/api";
import { Button, Input } from "../components/ui";

export function Logo({ size = 28 }: { size?: number }) {
  return <img src="/icons/favicon.svg" width={size} height={size} alt="" className="rounded-[9px]" />;
}

export function Login({ setup, canSetup, onDone }: { setup: boolean; canSetup: boolean; onDone: () => void }) {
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
      await api(setup ? "/api/auth/setup" : "/api/auth/login", { method: "POST", json: { password: pw } });
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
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
        {setup && !canSetup ? (
          <p className="text-[13px] text-muted">Immerse ist noch nicht eingerichtet. Die Ersteinrichtung (Passwort festlegen) geht nur aus dem Heimnetz.</p>
        ) : (
          <div className="space-y-3">
            {setup && <p className="text-[13px] text-muted">Willkommen! Lege ein Passwort fest. Damit meldest du dich künftig an.</p>}
            <Input type="password" autoFocus autoComplete={setup ? "new-password" : "current-password"} placeholder="Passwort" value={pw} onChange={(e) => setPw(e.target.value)} />
            {setup && <Input type="password" autoComplete="new-password" placeholder="Passwort wiederholen" value={pw2} onChange={(e) => setPw2(e.target.value)} />}
            {err && <p className="text-[12px] text-danger">{err}</p>}
            <Button variant="primary" className="w-full" loading={busy} disabled={pw.length < (setup ? 8 : 1)}>
              {setup ? "Passwort festlegen" : "Anmelden"}
            </Button>
            {setup && <p className="text-[11px] text-subtle">Mindestens 8 Zeichen.</p>}
          </div>
        )}
      </form>
    </div>
  );
}
