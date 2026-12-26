<div align="center">

<img src="src-tauri/icons/icon.png" width="96" alt="" />

# Model2Print

**Die All-in-one-App für 3D-Drucker: konstruieren, slicen, drucken.**
Millimetergenau wie ein CAD, so einfach wie Tinkercad. Mit Rust gebaut.

[**⬇ Herunterladen**](https://github.com/Emre1001/Model2Print/releases/latest) · Windows & Linux · Deutsch, English, Türkçe

![Model2Print mit 3DBenchy und Maßlinien](docs/benchy.png)

</div>

## Herunterladen

Alle Dateien liegen auf der [Release-Seite](https://github.com/Emre1001/Model2Print/releases/latest).

| System | Datei |
|---|---|
| Windows (Installation) | `…-setup.exe` oder `.msi` |
| Windows (ohne Installation) | `Model2Print-portable.exe` |
| Ubuntu, Debian, Mint | `.deb` |
| Fedora, openSUSE | `.rpm` |
| Andere Linux-Systeme | `.AppImage` (ausführbar machen, dann starten) |

Die Dateien sind nicht signiert. Windows fragt deshalb eventuell nach: **Weitere Informationen → Trotzdem ausführen**.

## Was die App kann

### Konstruieren

- Maßlinien am Teil: **Zahl anklicken, Wunschmaß eintippen**
- Drei Stufen: Anfänger, Mittel, Profi
- **Bohren** per Klick auf eine Fläche, M2 bis M8, mit Zylindersenkung
- **Kanten runden** oder anfasen
- Löcher, Gruppieren, Teilen, Spiegeln, Muster, Ausrichten, Stapeln, Auto-Ausrichten
- Gewinde, Zahnräder, Federn, Text und Namensschilder
- **219 fertige Teile** im Katalog und das **3DBenchy**, alles offline

| Bohren | Kanten runden |
|---|---|
| ![Bohr-Werkzeug](docs/drill.png) | ![Gerundete Kanten](docs/edges.png) |

### Slicen

- Infill in % mit sechs Mustern, normale Stützen und Baumstützen
- Zeigt **Material und Zeit** getrennt: Bauteil, Stützen, Spülabfall („Poop“) und gesamt
- Leise-Modus, Filament-Profile, Kosten und Druckverlauf

![Slicer mit Baumstützen](docs/slice.png)

### Drucken

- Mehrere Drucker: beim Drucken wählst du aus, bei nur einem geht es direkt los
- Bambu Lab (LAN): Status, Steuerung, Kamera bei A1/P1
- Klipper / Moonraker (Creality, Anycubic, …): zusätzlich Hochladen und Starten
- Export als STL, 3MF oder G-Code, auch direkt auf den USB-Stick

### Modelle finden

Eine gemeinsame Suche über NASA und Wikimedia (mit eigenem Token auch Thingiverse), dazu ein Tab mit Links zu MakerWorld, Printables und weiteren Seiten.

## Claude baut mit

In der App unter **Einstellungen → Claude verbinden** den Befehl kopieren und im Terminal ausführen.
Solange die App offen ist, siehst du live, wie Claude dein Modell baut.
Der Server hört nur auf `127.0.0.1` und verlangt den geheimen Token.

## Stand von Version 0.1

| Bereich | Stand |
|---|---|
| Konstruieren, Katalog, Claude (MCP) | getestet (Windows) |
| STL/3MF, Slicer, Material- und Zeitschätzung | automatisch getestet, **noch kein Probedruck** |
| Bibliothek-Suche | Suche getestet, Herunterladen noch nicht |
| Drucker (Bambu LAN, Moonraker) | **noch nicht an echten Geräten getestet** |
| USB-Stick, „In Bambu Studio öffnen“ | noch nicht getestet |
| Linux | wird automatisch gebaut, **noch nicht ausprobiert** |
| Android / iOS | noch keine App |

### Grenzen

- Der eingebaute G-Code ist allgemein (Marlin/Klipper). Für **Bambu-Drucker** öffnet die App Bambu Studio.
- Der eingebaute Slicer druckt einfarbig, ohne Bridging. Mehrfarbdruck läuft über Bambu Studio; Spülmengen sind Schätzungen.
- MakerWorld und Printables bieten Apps keine Suche an, ihre Modelle erscheinen deshalb nicht in der App-Suche.
- Bambu-Zertifikate sind selbstsigniert und werden im LAN nicht geprüft. Zugangscodes liegen unverschlüsselt in den App-Daten.

## Selbst bauen

Benötigt [Rust](https://rustup.rs) und [Node](https://nodejs.org). Unter Linux zusätzlich die [Tauri-Systempakete](https://tauri.app/start/prerequisites/).

```sh
npm ci
npm run build
cargo build --release -p model2print
```

Tests für Geometrie, Export, Slicer und MCP:

```sh
cargo test -p m2p-core
```

| Ordner | Inhalt |
|---|---|
| `crates/core` | Geometrie, Dateiformate, Slicer, MCP (reines Rust) |
| `src-tauri` | App, Drucker-Anbindung, Bibliothek |
| `app` | Oberfläche (JavaScript, three.js) |

3DBenchy ist gemeinfrei (public domain).
