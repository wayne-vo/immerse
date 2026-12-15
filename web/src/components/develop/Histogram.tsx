import { useEffect, useRef } from "react";

export type Hist = { r: Uint32Array; g: Uint32Array; b: Uint32Array; max: number } | null;

/** RGB histogram like Lightroom: additive colour overlap, grey where all channels meet. */
export function Histogram({ hist, info }: { hist: Hist; info?: React.ReactNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth * dpr;
    const H = cv.clientHeight * dpr;
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    if (!hist) return;
    ctx.globalCompositeOperation = "lighter";
    const chans: [Uint32Array, string][] = [
      [hist.r, "rgba(255,70,70,0.75)"],
      [hist.g, "rgba(70,220,90,0.75)"],
      [hist.b, "rgba(80,120,255,0.8)"],
    ];
    for (const [arr, color] of chans) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < 256; i++) {
        const v = Math.sqrt(Math.min(1, arr[i] / hist.max));
        ctx.lineTo((i / 255) * W, H - v * (H - 2));
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }, [hist]);
  const clipLo = hist ? hist.r[0] + hist.g[0] + hist.b[0] > 0 : false;
  const clipHi = hist ? hist.r[255] + hist.g[255] + hist.b[255] > 0 : false;
  return (
    <div className="relative">
      <canvas ref={ref} className="h-24 w-full rounded-lg bg-black/35" />
      <span className={`absolute top-1.5 left-1.5 size-2 rounded-sm ${clipLo ? "bg-accent-2" : "bg-white/10"}`} title="Tiefen beschnitten" />
      <span className={`absolute top-1.5 right-1.5 size-2 rounded-sm ${clipHi ? "bg-danger" : "bg-white/10"}`} title="Lichter beschnitten" />
      {info && <div className="mt-1.5 flex justify-center gap-3 text-[11px] text-subtle tabular-nums">{info}</div>}
    </div>
  );
}
