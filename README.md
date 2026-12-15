# Immerse

Selbst gehosteter RAW-Editor als Lightroom-Ersatz, der auf [Immich](https://immich.app) aufsetzt.
Fotos (vor allem RAW) werden nicht-destruktiv bearbeitet und beim Finalisieren als fertiges JPEG
zurück nach Immich gelegt. Das RAW wandert danach in den Immich-Papierkorb.

## Funktionen

- **Bibliothek**: Fotos aus Immich nach Monat, Album, Favoriten oder „Bearbeitet“, Filter „Nur RAW“,
  Mehrfachauswahl (⌘/Strg-, Shift-Klick, ⌘A)
- **Entwickeln** (Lightroom-Layout): Weißabgleich, Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz,
  Struktur, Klarheit, Dunst entfernen, Dynamik, Sättigung, Gradationskurve (RGB + Kanäle), HSL für 8
  Farbbereiche, Schärfen, Vignette, Körnung, Freistellen/Drehen/Spiegeln/Ausrichten, Bereichsreparatur
  (Reparieren/Kopieren), Histogramm, Vorher/Nachher, Verlauf mit Rückgängig
- **Massenbearbeitung**: Einstellungen kopieren/einfügen, synchronisieren auf die Auswahl, „Vorherige“,
  Presets (mit Auswahl der Gruppen)
- **Finalisieren**: JPEG in voller Auflösung, EXIF des Originals (exiftool), Upload als neues Asset,
  Alben, Favorit, Bewertung und Beschreibung übernehmen, Original in den Immich-Papierkorb

Bis zum Finalisieren bleibt alles änderbar: pro Foto liegt nur ein Rezept (JSON) in der Datenbank von Immerse.

## Architektur

```
Browser (React + WebGL2)          Immerse-Server (Node, Hono, SQLite)          Immich
  Vorschau + Export rendern  ⇄    Rezepte, Presets, Anmeldung            ⇄     API (API-Key)
  Heilpinsel (CPU)                RAW-Entwicklung: LibRaw dcraw_emu
                                  Finalisieren: exiftool, Upload, Papierkorb
```

- Der Server entwickelt RAWs mit LibRaw (`dcraw_emu -4 -w -o 1 -q 3`) zu linearem 16-Bit-RGB und schickt
  das an den Browser (halbe Größe zum Bearbeiten, volle Größe zum Exportieren, mit Cache).
- Alle Regler laufen im Browser in einem WebGL2-Shader. Vorschau und finales JPEG nutzen denselben
  Code, deshalb sieht das Ergebnis aus wie die Vorschau. Radien sind relativ zur Bildgröße.
- Immich v3 kann die Datei eines Assets nicht ersetzen, deshalb wird das JPEG als neues Asset hochgeladen.

## Betrieb

Läuft als Docker-Stack auf CT 184 „immerse“ (`/opt/stacks/immerse`). Der Timer `immerse-deploy.timer`
holt alle 2 Minuten `main`, baut das Image und startet es neu (`journalctl -u immerse-deploy`).

- Port 8184 (Reverse Proxy: https://immerse.intersphere.me, `client_max_body_size 0;`)
- Daten in `./data`: `immerse.db` (Rezepte, Presets, Einstellungen, Sitzungen), `cache/` (entwickelte
  RAWs, max. `CACHE_GB`), `thumbs/` (Vorschaubilder der bearbeiteten Fotos). Für das Backup reicht
  `data/immerse.db` (und optional `data/thumbs`).
- Beim ersten Aufruf aus dem Heimnetz wird ein Passwort festgelegt. Danach unter Einstellungen die
  Immich-Adresse (intern, z. B. `http://192.168.178.174:2283`) und einen API-Schlüssel eintragen.

## Entwicklung

```
npm install
npm run dev        # Server auf :3000 (Daten in .data/), Vite auf :5173
npm run typecheck
npm run build
```

Benötigt lokal `dcraw_emu` (libraw-bin / libraw-tools) und `exiftool`.

## Tastenkürzel

| Taste | Wirkung |
|---|---|
| G / D | Bibliothek / Entwickeln |
| ← → | Vorheriges / nächstes Foto |
| R | Freistellen |
| Q | Bereichsreparatur |
| \\ | Vorher/Nachher |
| Z | Zoom Einpassen / 1:1 |
| ⌘Z / ⌘⇧Z | Rückgängig / Wiederholen |
| ⌘⇧C / ⌘⇧V | Einstellungen kopieren / einfügen |
| ⌘A | Alle auswählen (Bibliothek) |
