import { useEffect } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api, type LibAsset, type Scope } from "./api";
import { setState, useApp } from "./store";

type Page = { items: LibAsset[]; nextPage: number | null; total: number; pending?: boolean };

function scopeBody(s: Scope) {
  switch (s.kind) {
    case "month":
      return { month: s.month };
    case "album":
      return { albumId: s.id };
    case "folder":
      return { folderId: s.id, folderAll: !!s.all };
    case "edited":
      return { edited: true };
    case "favorites":
      return { favorite: true };
    case "trash":
      return { trash: true };
    default:
      return {};
  }
}

/** Loads the assets of the current scope (all pages, progressively) into the app store. */
export function useScopeAssets() {
  const scope = useApp((s) => s.scope);
  const q = useInfiniteQuery({
    queryKey: ["assets", scope],
    queryFn: ({ pageParam }) => api<Page>("/api/assets/search", { method: "POST", json: { ...scopeBody(scope), page: pageParam } }),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (last.nextPage && all.length < 20 ? last.nextPage : undefined),
    // A folder's photos without an album are known once the albums' folders are worked out: ask again until then.
    refetchInterval: (q) => (q.state.data?.pages[0]?.pending ? 3000 : false),
  });
  useEffect(() => {
    if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
  }, [q.hasNextPage, q.isFetchingNextPage, q]);
  useEffect(() => {
    const items = q.data?.pages.flatMap((p) => p.items) ?? [];
    setState((s) => {
      const ids = new Set(items.map((a) => a.id));
      return {
        assets: items,
        selection: s.selection.filter((id) => ids.has(id)),
        current: s.current && ids.has(s.current) ? s.current : (items[0]?.id ?? null),
      };
    });
  }, [q.data]);
  return { loading: q.isLoading || !!q.data?.pages[0]?.pending, error: q.error as Error | null, fetching: q.isFetching, total: q.data?.pages[0]?.total ?? 0 };
}

export function scopeTitle(s: Scope) {
  switch (s.kind) {
    case "all":
      return "Alle Fotos";
    case "edited":
      return "Bearbeitet";
    case "favorites":
      return "Favoriten";
    case "trash":
      return "Papierkorb";
    case "album":
      return s.name;
    case "folder":
      return s.all ? `${s.name} · alle Fotos` : s.name;
    case "month": {
      const [y, m] = s.month.split("-").map(Number);
      return new Date(y, m - 1, 1).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
    }
  }
}
