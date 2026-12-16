import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { MenuHost } from "./components/Menu";
import { qc } from "./lib/query";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <App />
      <MenuHost />
    </QueryClientProvider>
  </StrictMode>,
);
