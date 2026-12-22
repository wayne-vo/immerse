import { lazy, Suspense, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Loader2, Settings as SettingsIcon } from "lucide-react";
import { api, type AuthState, type Status } from "./lib/api";
import { getState, setState, useApp } from "./lib/store";
import { usePrepareRaws } from "./lib/prepare";
import { useScopeAssets } from "./lib/assets";
import { FinalizeHost, JobsPanel, SettingsDialog } from "./components/dialogs";
import { InfoHost, toggleInfo } from "./components/PhotoInfo";
import { openShare, ShareHost } from "./components/ShareDialog";
import { Button, cn, IconButton, Toaster } from "./components/ui";
import { ImportDialog, openImport } from "./components/ImportDialog";
import { useLayout } from "./lib/layout";
import { Library } from "./pages/Library";
import { Login, Logo } from "./pages/Login";
import { CullView, useCullKeys } from "./components/Cull";
import { AddToAlbumHost } from "./components/Albums";

/** The editor is its own file: the library starts without it, and it is fetched as soon as the browser has time. */
const loadDevelop = () => import("./pages/Develop");
const Develop = lazy(() => loadDevelop().then((m) => ({ default: m.Develop })));

export function App() {
  const qc = useQueryClient();
  const auth = useQuery({
    queryKey: ["auth"],
    queryFn: () => api<AuthState>("/api/auth/state"),
    staleTime: Infinity,
  });
  useEffect(() => {
    const h = () => void qc.invalidateQueries({ queryKey: ["auth"] });
    window.addEventListener("immerse:logout", h);
    return () => window.removeEventListener("immerse:logout", h);
  }, [qc]);

  if (auth.isLoading)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="size-5 animate-spin" />
      </div>
    );
  if (!auth.data?.loggedIn)
    return (
      <Login
        setup={!!auth.data?.setup}
        onDone={() => {
          void qc.invalidateQueries();
        }}
      />
    );
  return <Shell />;
}

function Shell() {
  const module = useApp((s) => s.module);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const layout = useLayout();
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<Status>("/api/status") });
  useScopeAssets();
  useCullKeys();
  usePrepareRaws();
  useEffect(() => {
    if (status.data && !status.data.configured) setState({ settingsOpen: true });
  }, [status.data]);

  useEffect(() => {
    const load = () => void loadDevelop().catch(() => undefined);
    // Safari has no requestIdleCallback.
    const h = setTimeout(() => ("requestIdleCallback" in window ? window.requestIdleCallback(load, { timeout: 3000 }) : load()), 1000);
    return () => clearTimeout(h);
  }, []);

  // Global shortcuts: G = grid (library), D = develop, I = photo info.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, [contenteditable]")) return;
      // ⌘⇧E = share / export (the editor handles it itself, with the recipe not saved yet)
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "e") {
        const s = getState();
        if (s.module === "develop") return;
        const ids = s.selection.length ? s.selection : s.current ? [s.current] : [];
        if (ids.length) {
          e.preventDefault();
          openShare(ids);
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "g") setState({ module: "library", view: "grid" });
      if (e.key === "d") setState((s) => (s.current ? { module: "develop", view: "grid" } : {}));
      if (e.key === "i") toggleInfo();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // Files dropped anywhere on the app (from Finder, a card reader …) open the import.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length || e.defaultPrevented) return;
      e.preventDefault();
      openImport([...e.dataTransfer.files]);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  // Touch layouts: Develop brings its own top bar, so the app bar steps aside.
  const bar = layout === "desktop" || module === "library";
  const phone = layout === "phone";
  return (
    <div className="flex h-full flex-col">
      {bar && (
        <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-bg px-4 touch:h-14 touch:gap-2 touch:px-3">
          <Logo size={layout === "desktop" ? 24 : 30} />
          {!phone && <span className="font-display text-[15px] font-bold tracking-tight touch:text-[18px]">Immerse</span>}
          {status.data && !status.data.ok && status.data.configured && (
            <span className="rounded-full bg-danger-soft px-2.5 py-0.5 text-[11px] text-danger">Immich nicht erreichbar</span>
          )}
          <div className="flex-1" />
          <nav className="flex items-center gap-1 rounded-xl bg-surface-2/70 p-1">
            {(
              [
                ["library", "Bibliothek", "G"],
                ["develop", "Entwickeln", "D"],
              ] as const
            ).map(([id, label, key]) => (
              <button
                key={id}
                title={`${label} (${key})`}
                onClick={() => setState((s) => (id === "develop" && !s.current ? {} : { module: id }))}
                className={cn(
                  "rounded-lg px-3.5 py-1 text-[13px] font-semibold transition touch:px-4 touch:py-1.5 touch:text-[15px]",
                  module === id ? "bg-surface-3 text-fg shadow-card" : "text-muted hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </nav>
          {phone ? (
            <IconButton title="Importieren" onClick={() => openImport()}>
              <ImagePlus className="size-4" />
            </IconButton>
          ) : (
            <Button size="sm" onClick={() => openImport()} icon={<ImagePlus className="size-4" />} title="Fotos von Kamera, Karte oder Festplatte importieren">
              Importieren
            </Button>
          )}
          <IconButton title="Einstellungen" onClick={() => setState({ settingsOpen: true })}>
            <SettingsIcon className="size-4" />
          </IconButton>
        </header>
      )}
      <main className="min-h-0 flex-1">
        {module === "library" ? (
          <Library />
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-muted">
                <Loader2 className="size-5 animate-spin" />
              </div>
            }
          >
            <Develop key={layout} />
          </Suspense>
        )}
      </main>
      <CullView />
      <AddToAlbumHost />
      <SettingsDialog open={settingsOpen} onClose={() => setState({ settingsOpen: false })} />
      <JobsPanel />
      <FinalizeHost />
      <InfoHost />
      <ShareHost />
      <ImportDialog />
      <Toaster />
    </div>
  );
}
