# Immerse – Hinweise für Claude

- Sprache der Oberfläche und Doku: Deutsch. Code-Kommentare Englisch.
- Keine Produkt- oder Markennamen anderer Foto-Software (Vorbilder, Hersteller)
  in Code, Kommentaren, Doku, Commits, PRs oder Releases. Funktionen neutral beschreiben.
- Design: klassisches Desktop-Editor-Layout (Dark: Panels links/rechts, Filmstreifen), Bausteine wie Intersphere (`web/src/index.css`, `components/ui.tsx`),
  Farben aber farblos schwarz/grau (kein Lila, Akzent = hellgrau). Immer dunkel, Foto-Fläche neutral (`--canvas`).
- Drei Layouts über `useLayout()` (`web/src/lib/layout.ts`): desktop, tablet (Touch/iPad, Werkzeugleiste rechts)
  und phone (Schublade + untere Werkzeugleiste). Touch-Größen per Tailwind-Variante `touch:`
  (pointer: coarse); Änderungen an Reglern/Panels in allen drei Layouts prüfen (Playwright „iPad Pro 11 landscape“,
  „iPhone 15 Pro“). Telefon im Entwickeln: feste untere Leiste (Bearbeiten, Presets, Freistellen,
  Reparieren, Masken, Verlauf, Finalisieren); „Bearbeiten“ zeigt darüber eine Kategorie-Zeile (Auto, Optik, Licht, Farbe, Effekte,
  Details) und die Regler nur einer Kategorie (`phoneCat`, aktive nochmal antippen = einklappen). Das Regler-Blatt ist niedrig
  (`max-h-[30vh]`) und zeigt Regler einzeilig (`.sliders-inline`: Name, Regler, Wert), damit das Foto sichtbar bleibt.
  Objektivkorrektur/Optik steht in allen Layouts als erste Gruppe. Kopieren/Einfügen/Synchronisieren gehört zu „Bearbeiten“
  (`useTransfer`/`TransferButtons`: Desktop rechts unter dem Histogramm, iPad unter „Automatisch“, iPhone Knopf in der Kopfzeile).
- Zoom im Entwickeln: CSS-Transform (`zv` = Faktor zu „Einpassen“ + Verschiebung) auf der Fotobox, Canvas rendert in
  Zweierpotenzen mit (`renderZ`, max. Quellauflösung). Overlays darin rechnen über `getBoundingClientRect` zurück und
  teilen Strichstärken durch den Zoom. Trackpad-Pinch: Safari/iPad liefert nur `gesturestart/-change/-end` (Faktor `scale`,
  kein Strg+Rad, keine Touches) – Develop zoomt damit stufenlos, Lupe/Vergleich schalten den Zoom ein/aus; ein Touch-Pinch
  (zwei Pointer) läuft weiter über die Pointer-Handler, Strg+Rad wird während einer Geste ignoriert. Die Fotobox hat `will-change: transform` und wird daher als Bitmap skaliert:
  Kreise des Reparieren-Werkzeugs zeichnet `HealOverlay` deshalb per Portal in Bildschirmkoordinaten in `viewRef`
  (bleiben gestochen scharf), nur die Griffe liegen in der Box. Nicht gewählte Punkte nur als kleiner Ring (antippen = wählen, nochmal = abwählen); der Größen-Ring liegt in `Develop` mittig über dem Foto und bleibt, solange der Finger auf dem Regler ist. Zwei Finger werden in der Capture-Phase abgefangen; Touch-Punkte beim
  Reparieren erst beim Loslassen setzen, damit ein Pinch sie verwerfen kann.
- Volle Auflösung: Entwickeln lädt zuerst die Bearbeitungskopie (`PREVIEW_EDGE` 3200, RAW halb), beim Zoomen über
  1:1 oder im Werkzeug Reparieren lädt es `size=full` im Hintergrund nach (`FULL_EDGE` je Layout: Telefon 4096,
  Tablet 6144) und tauscht die Quelle, sobald keine KI-Auswahl offen ist. Doppeltippen/„1:1“ = Pixel des Originals.
  Nachbarfotos lädt `lib/engine/prefetch.ts` vor (Bearbeitungskopie + Rezept, Fahrtrichtung zuerst, Desktop/iPad ±2,
  Telefon ±1, Speicherdeckel je Layout); Develop zeigt sie ohne Laden an und prüft das Rezept danach still. Gespeicherte
  Rezepte meldet `rememberRecipe`, `immerse:recipes-changed` verwirft den Zwischenstand.
  RAW vorab: `usePrepareRaws` (`lib/prepare.ts`) schickt bei jedem Wechsel von `current` (Bibliothek, Lupe, Entwickeln)
  die RAWs ringsum (+10/−4) an `POST /api/assets/prepare`; der Server lädt und entwickelt sie nacheinander im
  Hintergrund (`prepare` in `develop.ts`, dcraw-Warteschlange mit Vorrang für wartende Anfragen). Übertragung
  `enc=imz`: verlustfrei gepackt (Differenz zum linken Nachbarn, Low-/High-Byte getrennt per zlib, ~35 % kleiner),
  Browser entpackt per `DecompressionStream`; ohne `enc` weiter 16-Bit-PPM.
- Bereichsreparatur-Modi (`heal.ts`): remove (Standard, „Entfernen“: Füllung aus dem Ring + nur Feinstruktur der
  Quelle, ganzzahliger Versatz), heal, clone, ai. Bestehende Modi nicht verändern (gespeicherte Rezepte).
  „Entfernen“ hat den Schalter Normal/KI: KI sammelt angetippte Kreise (`aiQueue`, gestrichelt) und füllt sie mit „Alle entfernen“ nacheinander per LaMa (`aiCircles`, je ein Spot `mode:"ai"`, ein Rückgängig-Schritt).
- KI-Retusche (`server/src/ai.ts`, `web/src/lib/ai.ts`): optionaler Container `iopaint/` (Compose-Profil `ai`,
  IOPaint 1.6, LaMa + SAM 2.1 tiny, CPU). Server reicht nur durch (`/api/ai/*`, eine Anfrage zur Zeit). Ergebnis =
  Patch-PNG (sRGB + Alpha-Maske) unter `data/patches/<userId>/`, im Rezept als Spot `mode:"ai"` mit `patch`/`rect`;
  `applySpots` setzt ihn in Vorschau und Export identisch ein. Ohne erreichbares IOPaint blendet die App „KI“ aus.
  Maßstab für LaMa nach der Dicke des Lochs (2 × größte Randentfernung ≤ `HOLE_EDGE` = 160 Modellpixel), nicht
  nach seiner Länge: dünne Objekte (Stangen, Kabel) in voller Auflösung, dicke verkleinert (sonst Schlieren),
  dann Blockmuster glätten (`soften`) und Korn passend zur Umgebung (`addGrain`). Dicke Objekte (LaMa-Maßstab < `MAT_BELOW` 0,4)
  füllt MAT (`EXTRA_MODELS=mat`, Server wechselt per `/api/v1/model`) in einem Durchgang bei max. 512 px, mit
  Wertebereich gestaucht (sonst Farbpunkte), Median gegen Ausreißer, Farbabgleich (`matchTone`, R-G/B-G je
  Helligkeit nach oben begrenzt); dünne Zellen danach nochmals mit LaMa (MAT erfindet dort Objekte). MAT über
  512 px braucht >2,5 GB. Getestet und verworfen: Feinstruktur aus der Umgebung kopieren (punktig), ZITS
  (verschmiert, 37 s), MI-GAN (Artefakte). Lange Objekte in Zellen
  (`CELL` 512 px, Eingabe ≤ `TILE_MAX` 1024), bereits gefüllte Zellen dienen als Kontext. Kontext = 2 × Dicke.
  SAM-Masken werden geglättet und um ~2 SAM-Pixel erweitert. Patches alpha-gewichtet einsetzen (heal.ts).
  Weiche Kante (Regler „Weiche Kante“ auch bei KI, `feather` 0–1, Standard 0,5): die KI füllt eine um `band`
  breitere Fläche, die Patch-Alpha steigt vom Rand dieser Fläche über `ramp` Pixel weich an (Objekt + SAM-Spielraum
  immer voll ersetzt). Wird beim Entfernen in den Patch eingebacken, nachträglich nicht änderbar.
- Masken (lokale Korrekturen, Rezept-Gruppe `masks`, Werkzeug „Masken“, Taste K): je Maske Teile (`MaskComp`:
  linear, radial, brush, subject, sky, people) mit Hinzufügen/Abziehen/Schnitt und Umkehren, eigene Regler (`MaskAdj`)
  + Stärke, max. `MAX_MASKS` 16. `lib/engine/mask.ts` rastert jede Maske auf der CPU in festen `MASK_EDGE` 2048 px
  (Quellkoordinaten) → Vorschau = Export; Renderer als R8-Texture-Array, Regler werden pro Pixel zu den globalen
  addiert (Pass 1 Ton/Farbe, Pass 2 Schärfen/Rauschen). Schärfen je Maske mit eigenem Betrag/Radius/Details
  (`sharpness`, `sharpRadius`, `sharpDetail`): positiver Betrag = eigene Unschärfemaske, negativer = weniger globales Schärfen. KI-Teile speichern ein Graustufen-PNG über `/api/patches`
  (`lib/masks.ts`, Kanten per Guided Filter ans Foto angepasst). Erkennung lokal: `iopaint/segment.py` (Port 8081 im
  KI-Container, `SEGMENT_URL`): Motiv = ISNet (ONNX), Himmel/Personen = Mask2Former (COCO panoptisch), Modelle nach
  3 min Leerlauf entladen. Optional fal.ai SAM 3 (`/api/ext/masks`, Himmel/Personen, Schalter Lokal/fal.ai).
  „Personen im Hintergrund“ (Reparieren und Masken): nummerierte Kästen, Vorauswahl = alle bis auf die größten,
  „Mit KI entfernen“ = je Person ein KI-Spot, ein Rückgängig-Schritt. Rote Überlagerung (`maskView`): Auto (Standard,
  sichtbar nach Auswählen/Anlegen/Zeichnen, weg sobald ein Masken-Regler bewegt wird), Immer, Aus; solange ein Regler
  gehalten wird nie; Maus über einer Maske in der Liste zeigt sie kurz. Im Shader `toneMap` das `tanh`-Argument
  begrenzen (sonst NaN = schwarze Flecken bei starker Belichtung).
- Externe KI (`server/src/external.ts`): bevorzugt fal.ai (Entfernen: `fal-ai/flux-pro/v1/erase`, ≤ 4 MP, ~3–4 Cent; mit Wunsch-Text `fal-ai/flux-pro/v1/fill` – Fill malt sonst Objekte hinein; synchron, Bild + Maske als
  Data-URI, Maske weiß = füllen, Fill 0,05 $ je angefangenem MP, ≤ 2 MP, Größen in 16er-Schritten; Guthaben
  `GET api.fal.ai/v1/account/billing?expand=credits`, Schlüssel `user_settings.falKey`). Alternativ ElevenLabs-Bild-API (`POST /v1/flows/image`, `gpt-image-2`, Bild +
  Maske inline als PNG, transparent = darf geändert werden; Ergebnis per `GET /v1/flows/image/:id` abfragen).
  Schlüssel je Benutzer in `user_settings.elevenlabsKey`, nie an den Browser. Kosten = Differenz von
  `/v1/user/subscription` vorher/nachher. Browser schickt nur einen Ausschnitt in einem erlaubten Seitenverhältnis
  (`EXT_RATIOS`, notfalls aufgefüllt). Test ohne Konto: `ELEVENLABS_URL` bzw. `FAL_RUN_URL`/`FAL_API_URL` auf eine Nachbildung zeigen lassen.
- Auslieferung (`server/src/delivery.ts`): `clientIp`, JSON-Komprimierung, CSP der Startseite (Skripte nur aus eigenen Dateien bzw. über die
  Prüfsumme des Schnipsels in `index.html`). Gebaute Dateien liegen zusätzlich als .br/.gz vor (`web/scripts/precompress.mjs`).
  Ändernde Anfragen nur von den eigenen Seiten (`sameOrigin` in `auth.ts`). Entwickeln ist ein eigenes Bündel (`lazy` in `App.tsx`),
  wird kurz nach dem Start vorgeladen.
- Deploy: Push auf `main` → CT 184 baut innerhalb von 2 Minuten neu (immerse-deploy.timer). Kein CI nötig.
  PRs direkt mergen (Projektvorgabe).
- Secrets nie ins Repo: Immich-Adressen und API-Key stehen je Benutzer in der App-Datenbank (`user_settings`).
- Öffentliches Repo, das jeder selbst hosten kann: keine persönlichen Adressen/Domains in Code, README oder
  Platzhaltern. Konfiguration nur in der App, Compose bleibt generisch.
- Mehrbenutzer: Rezepte, Presets, Finalisiert, Einstellungen und `thumbs/<userId>/` gehören einem Benutzer.
  Im Server immer `uid()` aus `context.ts` verwenden (setzt die Auth-Middleware bzw. die Finalisieren-Queue).
  Der erste Benutzer einer frischen Installation wird Admin (`/api/auth/setup`).
- Immich-Adresse: öffentlich (`immichUrl`, Links + Fallback) und optional lokal (`immichLocalUrl`, bevorzugt,
  wenn `/api/server/ping` antwortet).
- Rendering muss in Vorschau und Export identisch bleiben: jede Bildänderung gehört in
  `web/src/lib/engine/renderer.ts` (Shader) bzw. `heal.ts`, nie nur in die Vorschau.
  Radien relativ zur Bildgröße (`fullLong`), nicht in festen Pixeln.
  Rauschreduzierung (`detail.noise`/`colorNoise`, Pass 2 vor dem Schärfen): bilateral 5×5, Schrittweite
  ~1,2 Vollbild-Pixel; wirkt erst bei 1:1 voll.
- Ton-Pipeline (Pass 1): Belichtung/WB szenen-linear ohne Kappen, Lichter/Tiefen/Kontrast/
  Struktur/Klarheit in Blendenstufen (log2-Luminanz) auf einer kantenbewahrenden Basisschicht (Pyramide hat
  `.r` linear, `.g` log2), erst danach `toneMap()` zum Bildschirm (auf Luminanz, Farbton bleibt, Chroma weich
  in den Gamut, `QK` 0,8). RAW: Grundbelichtung `RAW_BASELINE_EV`, Grundkurve `RAW_BASE` (Blenden um Mittelgrau →
  Anzeigewert, an Kamera-JPEGs echter RAW-Dateien gemessen, weichere Schulter), `RAW_PER_CHANNEL`, Grund-Farbrauschminderung
  `RAW_COLOR_NR`. JPEG ohne Regler = unverändert (Identität bis 1). Regler-Kennlinien am Graukeil kalibriert:
  Lichter = obere Hälfte (−100: 0,9 → ~0,77), Tiefen = untere Hälfte mit Schutz der Schwarztöne (+100: 0,1 → ~0,24),
  Kontrast hält die Enden, Weiß/Schwarz verschieben Weiß-/Schwarzpunkt. Nie Lichter/Tiefen auf gekapptem Bildschirmbild rechnen.
- RAW-Farbraum: dcraw `-o 4` (ProPhoto linear, Cache `*.wide.ppm`, Header `x-immerse-gamut: prophoto`), `source.ts`
  rechnet in lineares sRGB um und lässt Werte < 0 / > 1 stehen (kein Beschnitt bis zum Gamut-Mapping im Shader).
- Objektivkorrektur (`web/src/lib/engine/lens.ts`, Server `lens.ts`): Lensfun-Auszug `server/lensfun/lensfun.json`
  (Skript `server/scripts/lensfun.mjs`, CC BY-SA 3.0). Server wählt das Objektiv aus EXIF (oder `lens.name`),
  interpoliert nach Brennweite/Blende und rechnet in bildbezogene Polynome um (r = 1 an der Bildecke).
  Vignettierung in Pass 1 (linear), Verzeichnung + Farbsäume in Pass 2 nach der Geo-Matrix: Geo arbeitet auf dem
  korrigierten Bild, Spots bleiben in Original-Koordinaten. Overlays rechnen über `Renderer.mapper()` (nicht die
  Affin-Matrix). Rezept-Gruppe `lens`, Standard aus (alte Rezepte unverändert).
- Rezept-Format (`web/src/lib/engine/recipe.ts`) ist gespeichert – nur abwärtskompatibel erweitern
  (neue Felder mit Default in `DEF`, `full()` füllt fehlende auf). Gruppen = Einheit für Kopieren/Sync/Presets.
- Aussortieren (`lib/cull.ts`, `lib/filters.ts`, `components/Cull.tsx`, Server `cull.ts`): Sterne 0–5 in Immich
  (`PUT /api/assets {ids, rating}`), Markieren/Ablehnen nur in Immerse (`asset_marks.flag` 1/−1/0). Tasten global
  (M/X/U – Wayne will M statt P –, 0–5, Umschalt bzw. Feststelltaste oder „Auto-Weiter“ = weiter, ⌘Z in der
  Bibliothek = Rückgängig über `undo()`), Lupe „Sichten“ (E, Wischen ↑ markieren ↓ ablehnen, auch im Entwickeln)
  und Vergleich (C, 2–4 Fotos, gemeinsamer Zoom; ganze Serie bis 9). Serien-Übersicht (`view: "series"`) zum
  Prüfen/Vorsortieren; Lupe/Vergleich kehren über `back` dorthin zurück. Eigenes Kontextmenü (`ContextMenu.tsx`,
  Rechtsklick bzw. lange drücken), `img` ohne iOS-Callout; `body` ist `position: fixed`. Filterleiste wirkt über `visibleAssets` (gecacht) auf
  Raster, Filmstreifen und Tasten. Schärfe (`lib/sharpness.ts`) misst der Browser an der Immich-Vorschau (Laplace
  in den schärfsten Kacheln, 1024 px), gespeichert in `asset_marks.sharp`. Serien = gleiche Kamera; ≤ 3 s Abstand (Serienbild) gehört dazu, außer `sigDistance` > 0,6; bis 30 s nur bei
  gemessener Ähnlichkeit (≤ 0,4 zum Vorgänger, ≤ 0,55 zum ersten Foto der Serie). Getrennt bei anderem Bildinhalt (16×16-Signatur + Farbigkeit in `asset_marks.sig`, `sigDistance` > 0,3; s/w ≠ Farbe);
  „unscharf?“ relativ zum Schärfsten der Serie (< 60 %), sonst absolut (`BLUR_ABS`). Abgelehnte → Immich-Papierkorb. Die Serien-Übersicht misst das ganze
  Album (Fortschrittsbalken, 4 parallel). Papierkorb aus jedem Foto-Menü bzw. Entf/⌫/⌘⌫ (`trashPhotos`, ab 10 Fotos
  Rückfrage, Rückgängig stellt per `/api/assets/restore` wieder her; Schärfe/Signatur bleiben). Außerdem im Menü:
  Favorit (F, `/api/assets/favorite`), Zu Album hinzufügen (`AddToAlbumHost`), im Album „Aus Album entfernen“,
  „Ganze Serie auswählen“. Rückgängig-Stapel = Schritte mit `revert()`.
- Papierkorb: Katalog-Eintrag „Papierkorb“ (Scope `trash`, Suche mit `withDeleted` + `trashedAfter`, ohne `visibility`).
  Nur Ansehen + Wiederherstellen (`POST /api/assets/restore` → Immich `/trash/restore/assets`, setzt `finalized.trashed`
  zurück); kein endgültiges Löschen in Immerse. Frist aus Immich `/server/config` `trashDays`. Antippen öffnet hier die Lupe.
- Teilen (`components/ShareDialog.tsx`, `lib/share.ts`, Server `share.ts`): `openShare(ids, live?)` von überall
  (`ShareHost` in `App.tsx`, Foto-Menü, Teilen-Knopf im Entwickeln, ⌘⇧E, Seitenleiste). Ändert nichts in Immich.
  Browser rendert per `renderImage` (verkleinert ggf. aus der Bearbeitungskopie, halbiert stufenweise), JPEG direkt in
  der gewählten Qualität, sonst PNG; `POST /api/share/:id` wandelt per sharp in WebP/AVIF/TIFF (sRGB-Profil) und
  kopiert Metadaten mit exiftool (alle / ohne Ort = GPS danach löschen, `--GPS:all` wirkt nicht / keine).
  `navigator.share` erst im Klick auf „Teilen …“ (Nutzeraktion), mehrere Dateien ohne Teilen-Menü als ZIP.
  Quelle je Layout gedeckelt (`SHARE_MAX_EDGE`: Telefon 4096, Tablet 6144), sonst lädt iOS die Seite neu (Speicher).
- Finalisieren: `openFinalize(ids)` öffnet den Dialog von überall (`FinalizeHost` in `App.tsx`), auch über das Foto-Kontextmenü.
  Seitenleiste: Abschnitte „Einstellungen übertragen“ (`TransferSection`) und „Finalisieren“ (`FinalizeSection`); auf
  iPad/iPhone heißt der Tab „Finalisieren“ (früher „Mehr“). Auswahl mit ⌘/Strg/Umschalt auch im Touch-Layout (iPad-Tastatur).
- Kontextmenü überall (`components/Menu.tsx`): `MenuHost` (in `main.tsx`) schluckt jeden Rechtsklick, den keine
  Komponente behandelt – nie das Browser-/iOS-Menü („Schreibtools“). Bereiche geben Einträge per `onMenu(() => [...])`
  bzw. `openMenu`, Touch per `useLongPress` (nicht im Entwickeln: dort zeigt Gedrückthalten das Original). Fotos:
  `photoEntries`/`PhotoButton` in `ContextMenu.tsx`; `Section` hat Auf-/Zuklappen + optional `menu`, `Slider`
  Zurücksetzen/Wert eingeben; Textfelder eigenes Ausschneiden/Kopieren/Einfügen, `data-copy` für Codes.
  `html` ist `user-select: none` + `-webkit-touch-callout: none` (Textfelder ausgenommen). Neue Bereiche: Menü
  nur, wenn es etwas Sinnvolles bietet, sonst passiert nichts.
- Aufnahmedaten (`components/PhotoInfo.tsx`, Server `meta.ts`): schwebende Karte, Taste I, Info-Knopf in Entwickeln/Lupe,
  Kontextmenü „Aufnahmedaten“; folgt dem aktuellen Foto. `GET /api/assets/:id/meta` = Immich-EXIF + exiftool (`-lang de`)
  auf dem ersten MB des Originals (Range-Anfrage, oder Cache-Datei) für Programm, Messung, Blitz, WB, KB-Äquivalent,
  Seriennummern; Ergebnis im Speicher gecacht. Ohne exiftool nur die Immich-Daten.
- Immich-API: Version 3.x (`/api/search/metadata`, `/api/timeline/buckets`, Upload `POST /api/assets`
  ohne deviceId/deviceAssetId, Papierkorb `DELETE /api/assets {force:false}`).
- Testen ohne echtes Immich: kleine Nachbildung der benutzten Endpunkte + Playwright mit
  `--use-angle=swiftshader --enable-unsafe-swiftshader` (WebGL2 mit Float-Rendertargets).
- Album-Ordner = Immich-Tags (`server/src/folders.ts`): Ordner „Urlaub/2019“ = verschachtelter Tag, ganzer Tag-Baum
  wird als Ordner gezeigt (gleiche Struktur wie andere Apps am selben Immich). Immich kann Alben nicht taggen: In
  welchem Ordner ein Album liegt, entscheiden allein die Tags seiner Fotos (`placeAlbum`: der eigene, tiefste Tag,
  den mindestens die Hälfte trägt; Gleichstand → mehr gemeinsame Wörter mit dem Albumnamen, dann flacherer Ordner,
  dann Pfad). Identisch halten mit Intersphere (`server/src/services/photoPlacement.ts`).
  `album_tags` merkt sich nur das Ergebnis. `syncSoon` liest das im Hintergrund neu (beim ersten Aufruf, dann
  höchstens alle 5 min, `syncing` → Oberfläche fragt nach) und taggt Albumfotos ganz ohne Ordner-Tag mit dem Ordner
  des Albums. Album verschieben = alle anderen Ordner-Tags von seinen Fotos ab (außer ein anderes Album in jenem
  Ordner hält das Foto), neuen drauf – so ist ein Foto in genau einem Ordner, gleich in jeder App. Ein Ordner ist
  wie ein Verzeichnis: Klick auf den Namen öffnet ihn (Scope `folder`), `FolderContents` zeigt über dem Raster
  Übergeordneten Ordner, Unterordner und Alben als Kacheln, das Raster nur die Fotos ohne Album
  (`loosePhotoIds`: eigene Fotos minus Unterordner minus Fotos der Alben darin); Pfeil klappt nur auf/zu.
  Neues Album (Seitenleiste, Ordner-Menü, Kachel „Neues Album“ im Ordner, „Zu Album hinzufügen“ mit neuem Namen):
  `AlbumFolderChooser` wählt bzw. legt den Ordner an, vorgewählt = gerade geöffneter Ordner; `NewAlbumDialog` nimmt
  die Auswahl mit. Fotos, die einem Album hinzugefügt werden, wandern in dessen Ordner (`tagAlbumAdditions`).
  Immich schreibt jede Tag-Änderung in eine XMP-Begleitdatei und liest sie wieder ein (SidecarWrite →
  AssetExtractMetadata); schnelle Folgeänderungen können entfernte Tags zurückbringen oder gelöschte neu anlegen.
  Daher: Tags nie löschen, solange Fotos sie tragen (`deleteTag` nimmt sie erst ab), und Änderungen per
  `verifyLater` (10/30/75 s) nachprüfen. Gleich in Intersphere.
  Umbenennen/Verschieben
  baut den Tag-Zweig neu (Immich kann Tags nicht umbenennen); Ordner auflösen verschiebt Alben, Unterordner und
  Fotos eine Ebene hoch. Tag-IDs ändern sich dabei → Zuordnung über Pfad bzw. Tags eines Albumfotos reparieren
  (`repair`). Alte Tabellen `album_folders`/`album_folder_items` werden je Benutzer einmal in Tags umgewandelt.
  Scope `folder` mit `all` („Alle Fotos im Ordner“) = alle Fotos des Tags inkl. Unterordner. Finalisieren übernimmt Alben und Tags des Originals. Import: `POST /api/import` (Rohdaten als Body, eine Datei je Request)
  streamt nach `data/tmp` und lädt per `fs.openAsBlob` zu Immich hoch.
- iOS-Web-App: `#status-strip` + `apple-mobile-web-app-status-bar-style=default` (wie Intersphere),
  `#root` polstert oben `--top-strip` und unten die Safe Area. Kein `<label>` um mehrere Buttons (Field).
- 2FA/Passkeys (`server/src/security.ts`, wie Intersphere): TOTP-Geheimnis in `users.totp_secret`, Codes nur
  einmal (`totp_last_step`), Wiederherstellungscodes gehasht. Login mit 2FA: `/api/auth/login` → `challenge`
  → `/api/auth/login/2fa`. Passkey ersetzt Passwort + Code. Relying Party aus `PUBLIC_URL` bzw. Forwarded-Headern.
  Admin kann beides zurücksetzen (`PUT /api/users/:id {resetSecurity:true}`).
