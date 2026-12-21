/**
 * Asks the server to develop the RAWs around the selected photo ahead of time (library, loupe and
 * Develop alike), so opening one of them only has to transfer the finished file. The server works on
 * them one by one in the background, behind everything someone is waiting for; each new wish replaces
 * the previous one.
 */
import { useEffect } from "react";
import { api } from "./api";
import { useApp, visibleAssets } from "./store";

/** photos after / before the selected one */
const AHEAD = 10;
const BEHIND = 4;

export function usePrepareRaws() {
  const current = useApp((s) => s.current);
  const vis = useApp(visibleAssets);
  useEffect(() => {
    if (!current) return;
    const i = vis.findIndex((a) => a.id === current);
    if (i < 0) return;
    const t = window.setTimeout(() => {
      // nearest first, ahead before behind
      const order = [0];
      for (let k = 1; k <= AHEAD; k++) {
        order.push(k);
        if (k <= BEHIND) order.push(-k);
      }
      const ids = order.map((k) => vis[i + k]).filter((a) => a?.raw).map((a) => a!.id);
      if (ids.length) void api("/api/assets/prepare", { method: "POST", json: { ids } }).catch(() => {});
    }, 400);
    return () => window.clearTimeout(t);
  }, [current, vis]);
}
