<p align="center"><img src="web/public/icons/favicon.svg" width="112" alt="Immerse-Icon: gedämpftes Farbrad"></p>

<h1 align="center">Immerse</h1>

<p align="center">
  Selbst gehosteter Foto-Editor für <a href="https://immich.app">Immich</a> – sichten, bewerten, RAWs entwickeln, retuschieren.<br>
  Am Computer, auf dem iPad und auf dem iPhone.
</p>

---

Immerse holt deine Fotos (vor allem RAWs) aus Immich, lässt dich sie aussortieren und nicht-destruktiv bearbeiten
und legt beim **Finalisieren** ein fertiges JPEG zurück nach Immich. Das Original wandert danach in den
Immich-Papierkorb. Bis dahin bleibt alles änderbar: pro Foto liegt nur ein Rezept (JSON) in der Datenbank von Immerse.

Immich bleibt der einzige Ort deiner Fotos. Immerse speichert keine Bilder dauerhaft, nur Bearbeitungen,
Vorschaubilder und Einstellungen.

> **Status:** im täglichen Einsatz, aber jung. Getestet mit Immich 3.4 und Canon-RAWs (CR3).

## Funktionen

### Bibliothek und Ordner
- Fotos nach Monat, Album, Ordner, Favoriten, „Bearbeitet“ oder Papierkorb; Filter „Nur RAW“; Mehrfachauswahl
  (⌘/Strg-, Umschalt-Klick, ⌘A); Kontextmenü auf allem (Rechtsklick bzw. lange drücken).
- **Ordner wie Verzeichnisse**: Ordner sind verschachtelte Immich-Tags („Urlaub/Sölden“). Ein geöffneter Ordner
  zeigt Unterordner und Alben als Kacheln, darunter die Fotos, die in keinem Album liegen.
- Ein Album liegt in dem Ordner, dessen Tag seine Fotos tragen. Alben, deren Fotos schon getaggt sind, erscheinen
  von selbst im richtigen Ordner – und jede andere App am selben Immich sieht dieselbe Struktur.
- Alben per Ziehen oder Menü in Ordner verschieben, **neue Alben direkt in einem Ordner anlegen** (auch aus einer
  Auswahl, auch mit neuem Ordner), Ordner anlegen, umbenennen, verschieben, auflösen. Jedes Foto liegt in genau
  einem Ordner.
- **Import** von Kamera, Speicherkarte oder Festplatte (Dateien, ganzer Ordner oder ins Fenster ziehen) nach
  Immich – in „Alle Fotos“, ein vorhandenes oder ein neues Album. RAW+JPEG-Paare: das JPEG kann weggelassen
  werden. Duplikate erkennt Immich.

### Aussortieren und Bewerten
- Sterne 0–5 (in Immich gespeichert), Markieren und Ablehnen (in Immerse), Favorit; Tasten mit „Auto-Weiter“.
- **Sichten**: Vollbild zum Durchgehen, auf Touch mit Wischen (↑ markieren, ↓ ablehnen).
- **Vergleichen**: 2–4 Fotos nebeneinander mit gemeinsamem Zoom.
- **Serien**: Serienbilder und ähnliche Aufnahmen werden erkannt (Zeitabstand + Bildvergleich im Browser),
  eine Übersicht zum Prüfen und Vorsortieren, „Bestes je Serie“, Schärfemessung und Hinweis auf unscharfe Fotos.
- Filterleiste (Markierung, Sterne, bearbeitet, Kamera, Bestes je Serie, unscharf).
- Abgelehnte oder gelöschte Fotos in den Immich-Papierkorb, mit Rückgängig; **Papierkorb** ansehen und
  wiederherstellen.
- **Aufnahmedaten** (Taste I): Kamera, Objektiv, Belichtung, Programm, Messung, Blitz, Ort mit Kartenlink.

### Entwickeln
- Weißabgleich, Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz, Struktur, Klarheit, Dunst entfernen,
  Dynamik, Sättigung, Gradationskurve (RGB + Kanäle), HSL für 8 Farbbereiche, Schärfen, Rauschreduzierung
  (Luminanz/Farbe), Vignette, Körnung, Freistellen/Drehen/Spiegeln/Ausrichten.
- **RAW-Pipeline** szenen-linear im großen Farbraum: Lichter und Tiefen rechnen in Blendenstufen auf dem
  unbeschnittenen Bild, Grundkurve an Kamera-JPEGs gemessen, Regler am Graukeil kalibriert.
- **Objektivkorrektur**: Verzeichnung, Vignettierung und Farbsäume per Profil aus der
  [Lensfun](https://github.com/lensfun/lensfun)-Datenbank (aus den Fotodaten oder von Hand), dazu manuelle
  Regler. Lensfun-Daten: CC BY-SA 3.0, siehe `server/lensfun/README.md`.
- **Masken** (lokale Korrekturen): linear, radial, Pinsel, Motiv, Himmel, Personen – kombinierbar (hinzufügen,
  abziehen, Schnitt, umkehren), je Maske eigene Regler inklusive Schärfen.
- **Reparieren**: Entfernen wie ein Retuschepinsel, Reparieren, Kopieren; mit KI Objekte antippen oder
  übermalen und entfernen lassen, „Personen im Hintergrund“ auf einen Schlag.
- Zoom per Pinch, Doppeltippen, Trackpad oder Z, volle Auflösung bei 1:1, Histogramm, Vorher/Nachher,
  Verlauf mit Rückgängig, Nachbarfotos werden vorgeladen.
- **Massenbearbeitung**: Einstellungen kopieren/einfügen, auf die Auswahl synchronisieren, „Vorherige“,
  Presets mit Gruppen.
- **Finalisieren** (auch viele auf einmal): JPEG in voller Auflösung mit dem EXIF des Originals, als neues Foto
  nach Immich mit denselben Alben, Ordnern, Favorit, Bewertung und Beschreibung; das Original in den Papierkorb.
- **Teilen** (⌘⇧E, Teilen-Knopf im Entwickeln, Foto-Menü): die aktuelle Bearbeitung als Datei, ohne Immich zu
  ändern – JPEG, PNG, WebP, AVIF oder TIFF, Originalgröße oder lange Kante 4096/2048/1080/eigene, Qualität,
  Metadaten alle/ohne Ort/keine. Auf iPhone/iPad über das Teilen-Menü des Geräts, sonst als Download (mehrere als ZIP).

### iPad und iPhone
- Eigene Touch-Ansichten: iPad mit Werkzeugleiste rechts und Filmstreifen, iPhone mit fester Leiste unten
  (Bearbeiten, Presets, Freistellen, Reparieren, Masken, Verlauf, Finalisieren) und Reglern nach Kategorie.
- Gedrückthalten zeigt das Original, Wischen blättert. Als Web-App auf den Home-Bildschirm legen.

### Konten
- Mehrere Benutzer, jeder mit eigenem Immich-Konto, eigenen Bearbeitungen, Presets und Einstellungen.
- Zwei-Faktor per Authenticator-App (mit Wiederherstellungscodes) und Passkeys (Face ID, Touch ID,
  Windows Hello, Sicherheitsschlüssel).

## Architektur

```
Browser (React + WebGL2)            Immerse-Server (Node, Hono, SQLite)           Immich
  Vorschau + Export rendern   ⇄     Benutzer, Rezepte, Presets, Ordner      ⇄     API (Schlüssel je Benutzer)
  Reparieren, Masken (CPU)          RAW-Entwicklung: LibRaw dcraw_emu
                                    Finalisieren: exiftool, Upload, Papierkorb
                                    optional: KI-Container (IOPaint, Masken)
```

- Der Server entwickelt RAWs mit LibRaw (`dcraw_emu`, linear, 16 Bit, großer Farbraum) und schickt sie an den
  Browser (Bearbeitungsgröße zuerst, volle Auflösung beim Zoomen und Exportieren, mit Zwischenspeicher).
- Alle Regler laufen im Browser in einem WebGL2-Shader. Vorschau und finales JPEG nutzen denselben Code,
  deshalb sieht das Ergebnis aus wie die Vorschau.
- Immich kann die Datei eines Fotos nicht ersetzen, deshalb wird das JPEG als neues Foto hochgeladen.

## Installation (selbst hosten)

Voraussetzungen: Docker mit Compose und ein laufendes [Immich](https://immich.app) ab Version 3.

```sh
git clone https://github.com/wayne-vo/immerse.git
cd immerse
docker compose up -d --build
```

Danach `http://<server>:8184` öffnen:

1. **Admin-Konto anlegen.** Der erste Aufruf einer frischen Installation legt das Administrator-Konto an.
   Mach das direkt nach dem ersten Start, bevor Immerse aus dem Internet erreichbar ist.
2. **Immich verbinden** (Einstellungen → Immich):
   - **Immich-Adresse**: die Adresse, unter der du Immich im Browser öffnest, z. B. `https://fotos.example.com`
   - **Lokale Adresse** (optional): z. B. `http://192.168.1.20:2283`, wenn Immerse und Immich im selben Netz
     laufen. Immerse nimmt dann diese Adresse und weicht sonst auf die öffentliche aus.
   - **API-Schlüssel**: in Immich unter Kontoeinstellungen → API-Schlüssel anlegen (Berechtigung „Alle“).
3. **Weitere Benutzer** (optional, Einstellungen → Benutzer): Jeder Benutzer verbindet sein eigenes Immich-Konto.

Konfiguration steht nur in der App. In `docker-compose.yml` lassen sich Port, Zeitzone (`TZ`) und die Größe des
RAW-Zwischenspeichers (`CACHE_GB`) anpassen. Für Passkeys hinter einem Reverse Proxy werden Host und Schema aus
`X-Forwarded-Host`/`X-Forwarded-Proto` genommen, optional fest per `PUBLIC_URL`.

**Aktualisieren:** `git pull && docker compose up -d --build`

**Daten und Backup:** alles liegt in `./data`. `immerse.db` enthält Benutzer, Rezepte, Presets und Einstellungen
(auch die Immich-API-Schlüssel, also vertraulich behandeln), `thumbs/` die Vorschaubilder der bearbeiteten Fotos,
`patches/` die Ergebnisse der KI-Retusche, `cache/` die entwickelten RAWs (kann jederzeit gelöscht werden). Für ein
Backup reichen `data/immerse.db`, `data/thumbs` und `data/patches`.

**Aus dem Internet erreichbar machen:** hinter einen Reverse Proxy mit HTTPS stellen. Uploads beim Finalisieren
und Importieren sind groß, deshalb das Upload-Limit aufheben (nginx: `client_max_body_size 0;`).

## KI (optional)

**Lokal** – der Container `iopaint` (IOPaint mit LaMa, MAT und SAM 2.1, dazu Motiv-, Himmel- und
Personenerkennung für Masken) läuft auf der CPU, braucht beim Arbeiten etwa 1,5–3 GB RAM und lädt beim ersten Start
einmalig rund 700 MB Modelle nach `data/models`:

```sh
echo COMPOSE_PROFILES=ai > .env
docker compose up -d --build
```

Ohne diesen Container blendet Immerse die KI-Funktionen aus.

**Extern** (Einstellungen → KI, eigener API-Schlüssel, Guthaben und Kosten werden angezeigt): [fal.ai](https://fal.ai)
für Entfernen und Füllen mit Wunsch-Text sowie Himmel-/Personenmasken, alternativ die Bild-API von
[ElevenLabs](https://elevenlabs.io). Gesendet wird nur der bearbeitete Ausschnitt mit Maske, keine Fotodaten.

## Tastenkürzel

| Taste | Wirkung |
|---|---|
| G / D | Bibliothek / Entwickeln |
| ← → | Vorheriges / nächstes Foto |
| E | Sichten (Vollbild) |
| C | Vergleichen |
| M / X / U | Markieren / Ablehnen / Markierung aufheben |
| 0–5 | Sterne |
| F | Favorit |
| I | Aufnahmedaten |
| R | Freistellen & Ausrichten |
| Q | Reparieren |
| K | Masken |
| \\ | Vorher/Nachher |
| Z | Zoom Einpassen / 1:1 |
| Entf / ⌫ | In den Papierkorb |
| ⌘Z / ⌘⇧Z | Rückgängig / Wiederholen |
| ⌘⇧C / ⌘⇧V | Einstellungen kopieren / einfügen |
| ⌘A | Alle auswählen |

## Entwicklung

```sh
npm install
npm run dev        # Server auf :3000 (Daten in .data/), Vite auf :5173
npm run typecheck
npm run build
```

Benötigt lokal `dcraw_emu` (libraw-bin / libraw-tools) und `exiftool`.

## Lizenz

[MIT](LICENSE): Jeder darf Immerse nutzen, verändern, weitergeben und auch gewerblich einsetzen – einzige Bedingung
ist, den Lizenzhinweis beizubehalten. Ausgenommen sind die Objektivdaten in `server/lensfun/`: Sie stammen aus
Lensfun und stehen weiter unter CC BY-SA 3.0. Immerse ist ein unabhängiges Projekt und gehört nicht zu Immich.
