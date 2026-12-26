# Model2Print

3D-Modelle millimetergenau bauen, slicen und drucken. Rust-Kern, Tauri-App, Oberfläche mit three.js.

## Starten

```powershell
.\target\release\model2print.exe
```

## Selbst bauen (Windows, Linux)

Benötigt Rust und Node. Unter Linux zusätzlich die [Tauri-Systempakete](https://tauri.app/start/prerequisites/).

```powershell
npm install
npm run build
cargo build --release -p model2print
```

Tests des Kerns (Geometrie, Export, Slicer, MCP):

```powershell
cargo test -p m2p-core
```

## Drucken

Unter **Drucker** beliebig viele Drucker mit Modell hinzufügen. **Drucken** fragt bei mehreren, welcher es sein soll, bei nur einem geht es direkt los.
Klipper/Moonraker bekommt den G-Code und startet; bei Bambu öffnet sich Bambu Studio.

## Claude verbinden

In der App unter **Einstellungen → Claude verbinden** den Befehl kopieren und im Terminal ausführen.
Solange die App offen ist, baut Claude live in der App. Der Server hört nur auf `127.0.0.1` und verlangt den Token.

## Stand

| Bereich | Stand |
|---|---|
| Modellieren, Löcher, Gruppieren, Teilen, Muster, Katalog (219 Teile), Maßlinien, Bohren, Kanten runden, 3DBenchy | getestet |
| Bibliothek-Suche (NASA, Wikimedia) | Suche getestet, **Herunterladen nicht geprüft** |
| STL/3MF, Slicer, Infill, Stützen, Material- und Zeitschätzung | automatisch getestet, **noch kein Probedruck** |
| Claude (MCP) | getestet |
| Bambu LAN (Status, Steuerung, Kamera A1/P1), Moonraker | geschrieben, **ohne echten Drucker nicht geprüft** |
| USB-Stick, „In Bambu Studio öffnen“, Thingiverse (eigener Token) | geschrieben, **nicht geprüft** |
| Linux | nicht gebaut |
| Handy (Android/iOS) | nur das schmale Ansichts-Layout; keine Handy-App |

## Grenzen

- Der eingebaute G-Code ist allgemein (Marlin/Klipper). Für Bambu-Drucker immer 3MF in Bambu Studio öffnen.
- Der eingebaute Slicer druckt einfarbig, ohne Bridging und ohne Stützschnittstellen. Mehrfarbdruck läuft über Bambu Studio; Spülmengen in der App sind Schätzungen.
- MakerWorld und Printables haben keine offizielle Such-Schnittstelle. Ihre Modelle sind deshalb nicht in der Bibliothek der App; die App öffnet die Seiten und importiert aus dem Download-Ordner.
- 3DBenchy (public domain) liegt der App bei.
- Bambu-Zertifikate sind selbstsigniert und werden im LAN nicht geprüft. Zugangscodes liegen unverschlüsselt in den App-Daten.

## Als Nächstes

Profile aus OrcaSlicer, Drucker automatisch im Netz finden, Netz-Reparatur, Messschieber-Assistent, Passungs-Testteil,
Multi-Platten-Projekte, QR-Code-Schilder, Foto nachzeichnen, Android-App, Updates über GitHub Releases.
