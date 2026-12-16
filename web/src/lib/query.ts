import { QueryClient } from "@tanstack/react-query";

/** The app's query cache (also used outside React, e.g. after restoring photos from the trash). */
export const qc = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } },
});
