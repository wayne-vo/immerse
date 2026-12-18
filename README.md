<p align="center"><img src="web/public/icons/favicon.svg" width="112" alt="Immerse-Icon: gedämpftes Farbrad"></p>

# Immerse

Selbst gehosteter RAW-Editor, der auf [Immich](https://immich.app) aufsetzt.
Fotos (vor allem RAW) werden nicht-destruktiv bearbeitet und beim Finalisieren als fertiges JPEG
zurück nach Immich gelegt. Das RAW wandert danach in den Immich-Papierkorb.

## Funktionen

- **Bibliothek**: Fotos aus Immich nach Monat, Album, Favoriten oder „Bearbeitet“, Filter „Nur RAW“,
  Mehrfachauswahl (⌘/Strg-, Shift-Klick, ⌘A)
- **Ordner für Alben**: Alben in (verschachtelte) Ordner sortieren, per Ziehen oder über das ⋯-Menü.
  Ordner sind verschachtelte Immich-Tags („Urlaub/2019“). Ein Album liegt in dem Ordner, dessen Tag seine Fotos
  tragen – Alben, deren Fotos schon getaggt sind, erscheinen also von selbst im richtigen Ordner, und andere Apps
  am selben Immich sehen dieselbe Struktur. Ein Ordner zeigt wie ein Verzeichnis seine Unterordner und Alben,
  darunter die Fotos, die in keinem Album liegen.
- **Import**: Fotos von Kamera, Speicherkarte oder Festplatte (Dateien, ganzer Ordner oder Ziehen ins
  Fenster) nach Immich hochladen – wahlweise nur in „Alle Fotos“, in ein vorhandenes oder ein neues Album
  (auch direkt in einen Ordner). RAW+JPEG-Paare: das JPEG kann weggelassen werden. Duplikate erkennt Immich.
- **Anmeldung**: Benutzerkonten, Zwei-Faktor per Authenticator-App (mit Wiederherstellungscodes) und Passkeys
  (Face ID, Touch ID, Windows Hello, Sicherheitsschlüssel) unter Einstellungen → Sicherheit. Passkeys brauchen
  HTTPS; hinter einem Reverse-Proxy werden Host und Schema aus `X-Forwarded-Host`/`X-Forwarded-Proto` bzw.
  `Host` genommen, optional fest per Umgebungsvariable `PUBLIC_URL`.
- **Web-App**: lässt sich auf iPad/iPhone zum Home-Bildschirm hinzufügen (Statusleisten-Fix wie Intersphere)
- **iPad und iPhone**: eigene Touch-Ansichten mit größerer Schrift und Reglern. iPad mit
  Werkzeugleiste rechts (Bearbeiten, Presets, Freistellen, Reparieren, Verlauf), Filmstreifen und Gedrückthalten
  für das Original; iPhone mit Werkzeugleiste unten, Reglern im Blatt darüber und Wischen zum Blättern
- **Entwickeln** (Panels links und rechts, Filmstreifen unten): Weißabgleich, Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz,
  Struktur, Klarheit, Dunst entfernen, Dynamik, Sättigung, Gradationskurve (RGB + Kanäle), HSL für 8
  Farbbereiche, Schärfen, Rauschreduzierung, Objektivkorrektur, Vignette, Körnung, Freistellen/Drehen/Spiegeln/Ausrichten, Bereichsreparatur
  (Entfernen wie ein Retuschepinsel für Pickel und Flecken, Reparieren, Kopieren, optional KI: Objekt antippen
  oder übermalen und entfernen lassen), Zoom per Pinch, Doppeltippen,
  Strg+Mausrad oder Z, Histogramm, Vorher/Nachher, Verlauf mit Rückgängig
- **Objektivkorrektur**: Verzeichnung, Vignettierung und Farbsäume des Objektivs per Profil aus der
  [Lensfun](https://github.com/lensfun/lensfun)-Datenbank (Objektiv aus den Fotodaten oder von Hand gewählt,
  Stärke einstellbar), dazu manuelle Regler für Objektive ohne Profil. Lensfun-Daten: CC BY-SA 3.0, siehe
  `server/lensfun/README.md`
- **Massenbearbeitung**: Einstellungen kopieren/einfügen, synchronisieren auf die Auswahl, „Vorherige“,
  Presets (mit Auswahl der Gruppen)
- **Finalisieren**: JPEG in voller Auflösung, EXIF des Originals (exiftool), Upload als neues Asset,
  Alben, Favorit, Bewertung und Beschreibung übernehmen, Original in den Immich-Papierkorb

Bis zum Finalisieren bleibt alles änderbar: pro Foto liegt nur ein Rezept (JSON) in der Datenbank von Immerse.

## Architektur

```
Browser (React + WebGL2)          Immerse-Server (Node, Hono, SQLite)          Immich
  Vorschau + Export rendern  ⇄    Benutzer, Rezepte, Presets             ⇄     API (Schlüssel je Benutzer)
  Heilpinsel (CPU)                RAW-Entwicklung: LibRaw dcraw_emu
                                  Finalisieren: exiftool, Upload, Papierkorb
```

- Der Server entwickelt RAWs mit LibRaw (`dcraw_emu -4 -w -o 1 -q 3`) zu linearem 16-Bit-RGB und schickt
  das an den Browser (halbe Größe zum Bearbeiten, volle Größe zum Exportieren, mit Cache).
- Alle Regler laufen im Browser in einem WebGL2-Shader. Vorschau und finales JPEG nutzen denselben
  Code, deshalb sieht das Ergebnis aus wie die Vorschau. Radien sind relativ zur Bildgröße.
- Immich v3 kann die Datei eines Assets nicht ersetzen, deshalb wird das JPEG als neues Asset hochgeladen.

## Installation (selbst hosten)

Voraussetzungen: Docker mit Compose und ein laufendes [Immich](https://immich.app) ab Version 3.

```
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
3. **Weitere Benutzer** (optional, Einstellungen → Benutzer): Jeder Benutzer verbindet sein eigenes
   Immich-Konto und hat eigene Bearbeitungen, Presets und Einstellungen.

Konfiguration steht nur in der App. In `docker-compose.yml` lassen sich Port, Zeitzone (`TZ`) und die
Größe des RAW-Zwischenspeichers (`CACHE_GB`) anpassen.

**Aktualisieren:** `git pull && docker compose up -d --build`

**Daten und Backup:** alles liegt in `./data`. `immerse.db` enthält Benutzer, Rezepte, Presets und
Einstellungen (auch die Immich-API-Schlüssel, also vertraulich behandeln), `thumbs/` die Vorschaubilder
der bearbeiteten Fotos, `cache/` die entwickelten RAWs (kann jederzeit gelöscht werden). Für ein Backup
reichen `data/immerse.db` und `data/thumbs`.

**Aus dem Internet erreichbar machen:** hinter einen Reverse Proxy mit HTTPS stellen. Uploads beim
Finalisieren sind groß, deshalb das Upload-Limit aufheben (nginx: `client_max_body_size 0;`).

**Upgrade von einer Version mit nur einem Passwort:** Das bisherige Passwort gehört jetzt zum Benutzer
`admin`. Die Immich-Einstellungen, Rezepte und Presets werden diesem Benutzer zugeordnet.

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

## KI-Retusche (optional)

Objekte entfernen (z. B. Mülleimer, Personen im Hintergrund) mit [IOPaint](https://github.com/Sanster/IOPaint):
LaMa füllt die Fläche, SAM 2.1 wählt ein Objekt per Antippen aus. Läuft auf der CPU, braucht beim Arbeiten etwa
1,5–2 GB RAM und beim ersten Start einmalig rund 350 MB Modelle (in `data/models`).

```sh
echo COMPOSE_PROFILES=ai > .env
docker compose up -d --build
```

Ohne diesen Container blendet Immerse den Modus „KI“ einfach aus.
