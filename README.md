<div align="center">

<img src="src-tauri/icons/icon.png" width="96" alt="" />

# Model2Print

**The all-in-one 3D printing app: design, slice, print.**
Precise to the millimetre like CAD, as easy as Tinkercad. Built with Rust.

[**⬇ Download**](https://github.com/Emre1001/Model2Print/releases/latest) · Windows & Linux · English, Deutsch, Türkçe

![Model2Print showing the 3DBenchy with dimension lines](docs/benchy.png)

</div>

## Download

All files are on the [release page](https://github.com/Emre1001/Model2Print/releases/latest).

| System | File |
|---|---|
| Windows (installer) | `…-setup.exe` or `.msi` |
| Windows (portable) | `Model2Print-portable.exe` |
| Ubuntu, Debian, Mint | `.deb` |
| Fedora, openSUSE | `.rpm` |
| Other Linux | `.AppImage` (make it executable, then run it) |

The files are not signed, so Windows may warn you: choose **More info → Run anyway**.

## Features

### Design

- Dimension lines on the part: **click a number and type the size you want**
- Three levels: Beginner, Intermediate, Pro
- **Bore holes** by clicking a face, M2 to M8, with counterbore
- **Round or chamfer edges**
- Holes, grouping, cutting, mirroring, patterns, alignment, stacking, auto orient
- Threads, gears, springs, text and name tags
- **219 ready-made parts** and the **3DBenchy**, all offline
- Undo and redo, keyboard shortcuts, touchpad support

| Bore tool | Rounded edges |
|---|---|
| ![Bore tool](docs/drill.png) | ![Rounded edges](docs/edges.png) |

### Slice

- A layer preview that shows **what will be on the plate**: every line in its real filament colour, or coloured by line type
- Infill from 0 to 100 % with six patterns, normal supports and lean tree supports
- **Material and time** split into part, supports, purge waste and total
- Quiet mode, filament profiles, cost and print history

![Sliced multicolour model with tree supports](docs/slice.png)

![Sliced 3DBenchy](docs/slice-benchy.png)

### Print

- Several printers: you pick one when printing; with only one it starts right away
- Bambu Lab (LAN): status, controls, camera on A1/P1
- Klipper / Moonraker (Creality, Anycubic, …): also upload and start
- Export STL, 3MF or G-code, also straight to a USB stick

### Find models

One search across NASA and Wikimedia (plus Thingiverse with your own token), and a tab with links to MakerWorld, Printables and more.

### Make it yours

System, light or dark theme, six accent colours, three languages, reduced motion.

## Let Claude build

In the app, open **Settings → Claude**, copy the command and run it in a terminal.
While the app is open, you watch Claude build your model live.
The server only listens on `127.0.0.1` and requires a secret token.

## Status

| Area | Status |
|---|---|
| Design, parts catalogue, Claude (MCP) | tested on Windows |
| STL/3MF, slicer, material and time estimate | covered by automated tests, **no test print yet** |
| Library search | search tested, downloading not yet |
| Printers (Bambu LAN, Moonraker) | **not yet tested on real devices** |
| USB stick, "Open in Bambu Studio" | not tested yet |
| Linux | built automatically, **not tried yet** |
| Android / iOS | no app yet |

### Limits

- The built-in G-code is generic (Marlin/Klipper). For **Bambu printers** the app opens Bambu Studio.
- The built-in slicer prints in one colour and does no bridging. Multicolour printing goes through Bambu Studio; purge amounts are estimates.
- MakerWorld and Printables offer no search for other apps, so their models do not show up in the in-app search.
- Bambu certificates are self-signed and are not verified on the LAN. Access codes are stored unencrypted in the app data.

## Build it yourself

You need [Rust](https://rustup.rs) and [Node](https://nodejs.org). On Linux also the [Tauri system packages](https://tauri.app/start/prerequisites/).

```sh
npm ci
npm run build
cargo build --release -p model2print
```

Tests for geometry, export, slicer and MCP:

```sh
cargo test -p m2p-core
```

| Folder | Content |
|---|---|
| `crates/core` | Geometry, file formats, slicer, MCP (pure Rust) |
| `src-tauri` | App, printer connections, library |
| `app` | User interface (JavaScript, three.js) |

3DBenchy is in the public domain.
