import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { MenuHost } from "./components/Menu";
import { qc } from "./lib/query";
import "./index.css";

// After an update the parts of the old version are gone from the server: load the new version (once).
window.addEventListener("vite:preloadError", (e) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem("immerse.reload") ?? 0) < 30_000) return;
    sessionStorage.setItem("immerse.reload", String(Date.now()));
  } catch {
    return;
  }
  e.preventDefault();
  location.reload();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <App />
      <MenuHost />
    </QueryClientProvider>
  </StrictMode>,
);
