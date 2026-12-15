# Immerse – Hinweise für Claude

- Sprache der Oberfläche und Doku: Deutsch. Code-Kommentare Englisch.
- Design: Layout wie Lightroom Classic (Dark), Farben/Bausteine wie Intersphere (wayne-vo/intersphere,
  `web/src/index.css`, `components/ui.tsx`). Immer dunkel, Foto-Fläche fast neutral grau (`--canvas`).
- Deploy: Push auf `main` → CT 184 baut innerhalb von 2 Minuten neu (immerse-deploy.timer). Kein CI nötig.
  PRs direkt mergen (Projektvorgabe).
- Secrets nie ins Repo: Immich-URL und API-Key stehen in der App-Datenbank (`data/immerse.db`).
- Rendering muss in Vorschau und Export identisch bleiben: jede Bildänderung gehört in
  `web/src/lib/engine/renderer.ts` (Shader) bzw. `heal.ts`, nie nur in die Vorschau.
  Radien relativ zur Bildgröße (`fullLong`), nicht in festen Pixeln.
- Rezept-Format (`web/src/lib/engine/recipe.ts`) ist gespeichert – nur abwärtskompatibel erweitern
  (neue Felder mit Default in `DEF`, `full()` füllt fehlende auf). Gruppen = Einheit für Kopieren/Sync/Presets.
- Immich-API: Version 3.x (`/api/search/metadata`, `/api/timeline/buckets`, Upload `POST /api/assets`
  ohne deviceId/deviceAssetId, Papierkorb `DELETE /api/assets {force:false}`).
- Testen ohne echtes Immich: kleine Nachbildung der benutzten Endpunkte + Playwright mit
  `--use-angle=swiftshader --enable-unsafe-swiftshader` (WebGL2 mit Float-Rendertargets).
