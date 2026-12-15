import { useState } from "react";
import { Fingerprint } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { isAbort, passkeysSupported, signInWithPasskey } from "../lib/passkey";
import { Button, Input, toast } from "../components/ui";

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
  // Second step after a correct password, when the account has an authenticator app.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    if (setup && pw !== pw2) return setErr("Die Passwörter stimmen nicht überein.");
    setBusy(true);
    try {
      if (challenge) {
        const r = await api<{
          usedRecoveryCode?: boolean;
          recoveryLeft?: number;
        }>("/api/auth/login/2fa", {
          method: "POST",
          json: { challenge, code },
        });
        if (r.usedRecoveryCode) toast(`Wiederherstellungscode verbraucht – noch ${r.recoveryLeft} übrig. Neue gibt es unter Einstellungen → Sicherheit.`);
        return onDone();
      }
      const r = await api<{
        ok: boolean;
        twoFactor?: boolean;
        challenge?: string;
      }>(setup ? "/api/auth/setup" : "/api/auth/login", {
        method: "POST",
        json: { username: name, password: pw },
      });
      if (r.twoFactor && r.challenge) {
        setChallenge(r.challenge);
        setCode("");
        return;
      }
      onDone();
    } catch (e) {
      if (challenge && e instanceof ApiError && e.status === 401 && /abgelaufen/.test(e.message)) {
        setChallenge(null);
        setPw("");
      }
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const passkey = async () => {
    setErr("");
    setBusy(true);
    try {
      await signInWithPasskey();
      onDone();
    } catch (e) {
      if (!isAbort(e)) setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ready = challenge
    ? code.replace(/\s/g, "").length >= 6
    : name.trim().length >= (setup ? 2 : 1) && pw.length >= (setup ? 8 : 1) && (!setup || pw2.length >= 8);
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
        {challenge ? (
          <div className="space-y-3">
            <p className="text-[13px] text-muted">Code aus deiner Authenticator-App eingeben – oder einen Wiederherstellungscode.</p>
            <Input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="text-center font-mono text-[18px] tracking-[0.3em]"
            />
            {err && <p className="text-[12px] text-danger">{err}</p>}
            <Button variant="primary" className="w-full" loading={busy} disabled={!ready}>
              Bestätigen
            </Button>
            <button type="button" className="w-full text-[12px] text-subtle hover:text-fg" onClick={() => (setChallenge(null), setPw(""), setErr(""))}>
              Zurück
            </button>
          </div>
        ) : (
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
            {setup && (
              <Input type="password" autoComplete="new-password" placeholder="Passwort wiederholen" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            )}
            {err && <p className="text-[12px] text-danger">{err}</p>}
            <Button variant="primary" className="w-full" loading={busy} disabled={!ready}>
              {setup ? "Admin-Konto anlegen" : "Anmelden"}
            </Button>
            {setup && <p className="text-[11px] text-subtle">Passwort mit mindestens 8 Zeichen.</p>}
            {!setup && passkeysSupported() && (
              <>
                <div className="flex items-center gap-3 py-1 text-[11px] text-subtle">
                  <div className="h-px flex-1 bg-line" />
                  oder
                  <div className="h-px flex-1 bg-line" />
                </div>
                <Button type="button" className="w-full" disabled={busy} onClick={() => void passkey()} icon={<Fingerprint className="size-4" />}>
                  Mit Passkey anmelden
                </Button>
              </>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
