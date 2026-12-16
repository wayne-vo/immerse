# Lensfun-Daten

`lensfun.json` ist ein Auszug aus der [Lensfun-Objektivdatenbank](https://github.com/lensfun/lensfun)
(Ordner `data/db`): Kameras mit Cropfaktor sowie Objektive mit Verzeichnung, chromatischer Aberration (TCA) und
Vignettierung. Die Datenbank steht unter der Lizenz
[Creative Commons BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) – © die Lensfun-Mitwirkenden.
Dieser Auszug steht unter derselben Lizenz.

Aktualisieren:

```sh
git clone --depth 1 https://github.com/lensfun/lensfun /tmp/lensfun
node server/scripts/lensfun.mjs /tmp/lensfun/data/db server/lensfun/lensfun.json
```

Stand: Lensfun-Commit f6becae (07.12.2026).
