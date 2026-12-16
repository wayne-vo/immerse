/**
 * Photo info card: the shooting data of a photo (camera, lens, focal length, aperture, shutter speed, ISO,
 * exposure program, flash, white balance, place …). Floating, non-modal: it stays open while browsing and
 * follows the current photo. Key I, the info buttons and the photo context menu open it.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Aperture,
  Camera,
  ExternalLink,
  Info,
  Loader2,
  MapPin,
  Star,
  X,
} from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { api, type PhotoMeta } from "../lib/api";
import { useLayout } from "../lib/layout";
import { getState, setState, useApp, visibleAssets } from "../lib/store";
import { cn, IconButton } from "./ui";

/** Opens the card for one photo (it follows the current photo again once that changes). */
export function openInfo(id?: string) {
  setState({ infoOpen: true, infoId: id ?? null });
}

export function toggleInfo() {
  const s = getState();
  setState({ infoOpen: !s.infoOpen, infoId: null });
}

/** Round info button for toolbars. */
export function InfoButton({ className }: { className?: string }) {
  const open = useApp((s) => s.infoOpen);
  return (
    <IconButton
      title="Aufnahmedaten (I)"
      active={open}
      onClick={toggleInfo}
      className={className}
    >
      <Info className="size-4" />
    </IconButton>
  );
}

export const metaQuery = (id: string) => ({
  queryKey: ["meta", id],
  queryFn: () => api<PhotoMeta>(`/api/assets/${id}/meta`),
  staleTime: 5 * 60_000,
});

/** Mounted once in App. */
export function InfoHost() {
  const open = useApp((s) => s.infoOpen);
  const infoId = useApp((s) => s.infoId);
  const current = useApp((s) => s.current);
  const module = useApp((s) => s.module);
  const view = useApp((s) => s.view);
  const layout = useLayout();
  const id = infoId ?? current;

  // a photo opened from the context menu: follow the current photo again once that changes
  useEffect(() => {
    if (getState().infoId && getState().infoId !== current)
      setState({ infoId: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setState({ infoOpen: false, infoId: null });
      }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [open]);

  // neighbours too, so browsing with the card open does not wait
  const qc = useQueryClient();
  useEffect(() => {
    if (!open || !id) return;
    const vis = visibleAssets(getState());
    const i = vis.findIndex((a) => a.id === id);
    if (i < 0) return;
    const t = setTimeout(() => {
      for (const n of [vis[i + 1], vis[i - 1]])
        if (n) void qc.prefetchQuery(metaQuery(n.id));
    }, 400);
    return () => clearTimeout(t);
  }, [open, id, qc]);

  const { data, isLoading, error } = useQuery({
    ...metaQuery(id ?? ""),
    enabled: open && !!id,
  });
  if (!open) return null;

  const fullscreen = module === "library" && view !== "grid";
  const pos =
    layout === "phone"
      ? "inset-x-2 top-[calc(var(--top-strip,0px)+3.75rem)] max-h-[62vh]"
      : layout === "tablet"
        ? "left-3 top-[calc(var(--top-strip,0px)+4.25rem)] w-[22rem] max-h-[calc(100%-9rem)]"
        : fullscreen
          ? "left-3 top-14 w-80 max-h-[calc(100%-5rem)]"
          : cn(
              module === "develop" ? "left-[16.75rem]" : "left-[15.75rem]",
              "top-[6.5rem] w-80 max-h-[calc(100%-8rem)]",
            );

  return (
    <div
      className={cn(
        "animate-fade-up fixed z-[45] flex flex-col overflow-hidden rounded-2xl border border-line bg-surface/95 shadow-float backdrop-blur-md",
        pos,
      )}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="flex items-center gap-2 border-b border-line py-2 pr-1.5 pl-3.5">
        <Info className="size-4 shrink-0 text-muted" />
        <div
          className="min-w-0 flex-1 truncate text-[13px] font-semibold touch:text-[15px]"
          title={data?.name}
        >
          {data?.name ?? "Aufnahmedaten"}
        </div>
        <IconButton
          title="Schließen (I)"
          onClick={() => setState({ infoOpen: false, infoId: null })}
        >
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="scroll-thin overflow-y-auto px-3.5 py-3">
        {!id ? (
          <p className="text-[12px] text-subtle touch:text-[14px]">
            Kein Foto ausgewählt
          </p>
        ) : isLoading ? (
          <div className="flex items-center gap-2 text-[12px] text-subtle touch:text-[14px]">
            <Loader2 className="size-4 animate-spin" /> Lese Aufnahmedaten …
          </div>
        ) : error || !data ? (
          <p className="text-[12px] text-danger touch:text-[14px]">
            {(error as Error)?.message ?? "Keine Daten"}
          </p>
        ) : (
          <InfoBody m={data} />
        )}
      </div>
    </div>
  );
}

// ---- formatting -----------------------------------------------------------------------------

const de = (n: number, d = 1) =>
  n.toLocaleString("de-DE", { maximumFractionDigits: d });

/** Exposure compensation in thirds/halves as photographers write it: +1/3, −1 2/3, ±0. */
export function formatBias(ev: number) {
  if (Math.abs(ev) < 0.01) return "±0 EV";
  const sign = ev > 0 ? "+" : "−";
  const a = Math.abs(ev);
  const whole = Math.floor(a + 1e-6);
  const rest = a - whole;
  let frac = "";
  for (const [den, nums] of [
    [3, [1, 2]],
    [2, [1]],
  ] as const) {
    const hit = nums.find((k) => Math.abs(rest - k / den) < 0.04);
    if (hit) {
      frac = `${hit}/${den}`;
      break;
    }
  }
  if (rest > 0.96) return `${sign}${whole + 1} EV`;
  if (!frac && rest > 0.04) return `${sign}${de(a, 2)} EV`;
  return `${sign}${whole ? whole : ""}${whole && frac ? " " : ""}${frac || (whole ? "" : "0")} EV`;
}

function formatShutter(t: string) {
  // "1/100" stays, "0.5" → "0,5", "30" → "30"
  return /\//.test(t) ? t : de(Number.parseFloat(t), 2);
}

function formatSize(b: number) {
  return b >= 1024 ** 2
    ? `${de(b / 1024 ** 2)} MB`
    : `${Math.round(b / 1024)} KB`;
}

function formatDate(iso: string) {
  // localDateTime: the camera's local time stored as if it were UTC → show it unchanged
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("de-DE", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  if (
    children === null ||
    children === undefined ||
    children === false ||
    children === ""
  )
    return null;
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-x-2 py-[3px] text-[12px] touch:grid-cols-[8.5rem_1fr] touch:text-[14px]">
      <span className="text-subtle">{label}</span>
      <span className="min-w-0 break-words text-fg">{children}</span>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-3 border-t border-line pt-2">
      <div className="mb-0.5 text-[10.5px] font-semibold tracking-wide text-subtle uppercase touch:text-[12px]">
        {title}
      </div>
      {children}
    </div>
  );
}

function Cell({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex flex-col items-center rounded-lg bg-surface-2 px-1 py-1.5">
      <span className="text-[13px] font-semibold text-fg tabular-nums touch:text-[15px]">
        {value ?? "–"}
      </span>
      <span className="text-[10px] text-subtle touch:text-[11.5px]">
        {label}
      </span>
    </div>
  );
}

function InfoBody({ m }: { m: PhotoMeta }) {
  const mp = m.width && m.height ? (m.width * m.height) / 1e6 : null;
  const place =
    m.place &&
    [m.place.city, m.place.state, m.place.country].filter(Boolean).join(", ");
  const map =
    m.place?.lat != null && m.place.lon != null
      ? `https://www.openstreetmap.org/?mlat=${m.place.lat.toFixed(5)}&mlon=${m.place.lon.toFixed(5)}#map=14/${m.place.lat.toFixed(5)}/${m.place.lon.toFixed(5)}`
      : null;
  const focus = [m.focusMode, m.afArea].filter(Boolean).join(" · ");
  return (
    <div>
      <div className="space-y-1">
        {m.camera && (
          <div className="flex items-center gap-2 text-[13px] font-semibold touch:text-[15px]">
            <Camera className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 truncate">{m.camera}</span>
          </div>
        )}
        {m.lens && (
          <div className="flex items-center gap-2 text-[12px] text-muted touch:text-[14px]">
            <Aperture className="size-4 shrink-0" />
            <span className="min-w-0 truncate" title={m.lens}>
              {m.lens}
            </span>
          </div>
        )}
      </div>

      {(m.focalLength || m.fNumber || m.exposureTime || m.iso) && (
        <div className="mt-2.5 grid grid-cols-4 gap-1.5">
          <Cell
            label="Brennweite"
            value={m.focalLength ? `${de(m.focalLength, 0)} mm` : null}
          />
          <Cell
            label="Blende"
            value={m.fNumber ? `f/${de(m.fNumber)}` : null}
          />
          <Cell
            label="Zeit"
            value={m.exposureTime ? `${formatShutter(m.exposureTime)} s` : null}
          />
          <Cell label="ISO" value={m.iso ? String(m.iso) : null} />
        </div>
      )}

      <Group title="Aufnahme">
        <Row label="Datum">{formatDate(m.date)}</Row>
        <Row label="Kleinbild-Äquiv.">
          {m.focal35 ? `${de(m.focal35, 0)} mm` : null}
        </Row>
        <Row label="Belichtungskorr.">
          {m.bias != null ? formatBias(m.bias) : null}
        </Row>
        <Row label="Programm">{m.program}</Row>
        {m.exposureMode && m.exposureMode !== m.program && (
          <Row label="Belichtung">{m.exposureMode}</Row>
        )}
        <Row label="Messung">{m.metering}</Row>
        <Row label="Blitz">{m.flash}</Row>
        <Row label="Weißabgleich">{m.whiteBalance}</Row>
        <Row label="Fokus">{focus || null}</Row>
        <Row label="Entfernung">{m.distance}</Row>
        <Row label="Bildfolge">{m.drive}</Row>
        <Row label="Verschluss">{m.shutter}</Row>
        <Row label="Stabilisator">{m.stabilizer}</Row>
      </Group>

      <Group title="Datei">
        <Row label="Format">
          {[m.format, m.raw ? "RAW" : null].filter(Boolean).join(" · ") || null}
        </Row>
        <Row label="Abmessungen">
          {m.width && m.height
            ? `${m.width} × ${m.height} px${mp ? ` · ${de(mp)} MP` : ""}`
            : null}
        </Row>
        <Row label="Dateigröße">
          {m.fileSize ? formatSize(m.fileSize) : null}
        </Row>
        <Row label="Farbraum">{m.colorSpace}</Row>
        <Row label="Bewertung">
          {m.rating || m.favorite ? (
            <span className="inline-flex items-center gap-1.5">
              {!!m.rating && (
                <span className="inline-flex">
                  {Array.from({ length: m.rating }, (_, i) => (
                    <Star key={i} className="size-3.5 fill-current text-fg" />
                  ))}
                </span>
              )}
              {m.favorite && <span className="text-muted">Favorit</span>}
            </span>
          ) : null}
        </Row>
        <Row label="Beschreibung">{m.description}</Row>
      </Group>

      {(place || map) && (
        <Group title="Ort">
          <div className="flex items-start gap-2 py-[3px] text-[12px] touch:text-[14px]">
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted" />
            <div className="min-w-0">
              {place && <div className="text-fg">{place}</div>}
              {map && (
                <a
                  href={map}
                  target="_blank"
                  rel="noreferrer"
                  className="text-muted tabular-nums hover:text-fg hover:underline"
                >
                  {de(m.place!.lat!, 5)}, {de(m.place!.lon!, 5)} · Karte
                </a>
              )}
            </div>
          </div>
        </Group>
      )}

      {(m.serial ||
        m.lensSerial ||
        m.shutterCount ||
        m.software ||
        m.artist ||
        m.copyright) && (
        <Group title="Gerät & Urheber">
          <Row label="Kamera-Nr.">{m.serial}</Row>
          <Row label="Objektiv-Nr.">{m.lensSerial}</Row>
          <Row label="Auslösungen">
            {m.shutterCount ? m.shutterCount.toLocaleString("de-DE") : null}
          </Row>
          <Row label="Firmware">{m.software}</Row>
          <Row label="Fotograf">{m.artist}</Row>
          <Row label="Copyright">{m.copyright}</Row>
        </Group>
      )}

      {!m.detailed && (
        <p className="mt-3 text-[11px] text-subtle touch:text-[12.5px]">
          Weitere Details (Programm, Blitz, Weißabgleich …) konnten aus der
          Originaldatei nicht gelesen werden.
        </p>
      )}

      {m.immichLink && (
        <a
          href={m.immichLink}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-fg hover:underline touch:text-[14px]"
        >
          <ExternalLink className="size-3.5" /> In Immich öffnen
        </a>
      )}
    </div>
  );
}
