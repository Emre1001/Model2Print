#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod library;
mod printers;

use m2p_core::{io, mcp, mesh::Mesh, scene, slice};
use printers::{Links, Printer};
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

const MCP_PORT: u16 = 47800;
const MAX_IMPORT: u64 = 300 * 1024 * 1024;

struct App {
    doc: Mutex<scene::Doc>,
    sliced: Mutex<Option<String>>,
    links: Links,
    data: PathBuf,
    token: String,
}

impl App {
    fn autosave(&self, s: &scene::Scene) {
        if let Ok(j) = serde_json::to_vec(s) {
            let _ = std::fs::write(self.data.join("autosave.m2p"), j);
        }
    }

    fn printers(&self) -> Vec<Printer> {
        std::fs::read(self.data.join("printers.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    fn printer(&self, id: &str) -> Result<Printer, String> {
        self.printers().into_iter().find(|p| p.id == id).ok_or_else(|| "printer not found".into())
    }
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn changed(app: &AppHandle, by: &str) {
    let state = app.state::<App>();
    state.autosave(&state.doc.lock().unwrap().scene);
    let _ = app.emit("scene", by);
}

fn geometry_key(o: &scene::Object) -> String {
    let mut h = DefaultHasher::new();
    let mut bare = o.clone();
    bare.mesh = Mesh::default();
    (bare.id, &bare.shape, bare.segments, bare.count).hash(&mut h);
    bare.mirror.hash(&mut h);
    bare.chamfer.hash(&mut h);
    for f in bare.size.iter().chain([&bare.radius, &bare.edge]).chain(bare.points.iter().flatten()) {
        f.to_bits().hash(&mut h);
    }
    o.mesh.t.len().hash(&mut h);
    serde_json::to_string(&bare.drills).unwrap_or_default().hash(&mut h);
    format!("{:x}", h.finish())
}

/// The scene for drawing. Geometry the UI already has (`known`) is not sent again.
#[tauri::command(async)]
fn view(app: State<App>, known: Vec<String>) -> Result<Value, String> {
    let doc = app.doc.lock().unwrap();
    let mut out = vec![];
    for o in &doc.scene.objects {
        let key = geometry_key(o);
        let mut v = serde_json::to_value(o).map_err(err)?;
        v.as_object_mut().map(|m| m.remove("mesh"));
        if !known.contains(&key) {
            let m = o.local()?;
            v["vertices"] = json!(m.v.iter().flatten().map(|&c| c as f32).collect::<Vec<_>>());
            v["triangles"] = json!(m.t.iter().flatten().collect::<Vec<_>>());
        }
        v["key"] = json!(key);
        out.push(v);
    }
    Ok(json!(out))
}

#[tauri::command(async)]
fn op(app: AppHandle, name: String, args: Value, step: Option<u64>) -> Result<Value, String> {
    let r = {
        let state = app.state::<App>();
        let mut doc = state.doc.lock().unwrap();
        doc.step = step;
        doc.apply(&name, &args)?
    };
    changed(&app, "user");
    Ok(r)
}

fn add_mesh_object(app: &AppHandle, name: String, mut mesh: Mesh, step: Option<u64>) -> Result<Value, String> {
    let (lo, hi) = mesh.bounds();
    // Put new imports in the middle of the plate, standing on it.
    let shift = [-(lo[0] + hi[0]) / 2.0, -(lo[1] + hi[1]) / 2.0, -lo[2]];
    mesh.v.iter_mut().for_each(|p| (0..3).for_each(|i| p[i] += shift[i]));
    let state = app.state::<App>();
    let id = {
        let mut doc = state.doc.lock().unwrap();
        let mut next = doc.scene.clone();
        next.next_id += 1;
        let id = next.next_id;
        next.objects.push(scene::from_mesh(id, name, "#4f8a8b".into(), mesh));
        doc.step = step;
        doc.apply("load", &json!({ "scene": next }))?;
        id
    };
    changed(app, "user");
    Ok(json!({ "id": id }))
}

#[tauri::command(async)]
fn import_model(app: AppHandle, path: String, step: Option<u64>) -> Result<Value, String> {
    let p = Path::new(&path);
    let mut data = vec![];
    std::fs::File::open(p).map_err(err)?.take(MAX_IMPORT + 1).read_to_end(&mut data).map_err(err)?;
    if data.len() as u64 > MAX_IMPORT {
        return Err("file is larger than 300 MB".into());
    }
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let mesh = match ext.as_str() {
        "stl" => io::from_stl(&data)?,
        "3mf" => io::from_3mf(&data)?,
        _ => return Err("only STL and 3MF can be imported".into()),
    };
    let name = p.file_stem().and_then(|s| s.to_str()).unwrap_or("import").to_string();
    add_mesh_object(&app, name, mesh, step)
}

/// Triangle soup from the UI (text shapes).
#[tauri::command(async)]
fn add_mesh(app: AppHandle, name: String, soup: Vec<f64>, step: Option<u64>) -> Result<Value, String> {
    let mut m = Mesh { v: soup.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect(), t: vec![] };
    m.t = (0..m.v.len() as u32 / 3).map(|i| [i * 3, i * 3 + 1, i * 3 + 2]).collect();
    let m = m.weld();
    if m.is_empty() {
        return Err("empty shape".into());
    }
    add_mesh_object(&app, name, m, step)
}

/// The classic test boat (3DBenchy, public domain).
#[tauri::command(async)]
fn add_benchy(app: AppHandle, step: Option<u64>) -> Result<Value, String> {
    add_mesh_object(&app, "3DBenchy".into(), io::from_stl(include_bytes!("../assets/3DBenchy.stl"))?, step)
}

fn write_model(app: &App, path: &Path) -> Result<(), String> {
    let doc = app.doc.lock().unwrap();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let data = match ext.as_str() {
        "stl" => io::to_stl(&doc.scene.merged()?),
        "3mf" => io::to_3mf(&doc.scene.bodies()?)?,
        "m2p" => serde_json::to_vec(&doc.scene).map_err(err)?,
        "gcode" => app.sliced.lock().unwrap().clone().ok_or("slice first")?.into_bytes(),
        _ => return Err("unknown file type".into()),
    };
    std::fs::write(path, data).map_err(err)
}

#[tauri::command(async)]
fn export_file(app: State<App>, path: String) -> Result<(), String> {
    write_model(&app, Path::new(&path))
}

#[tauri::command(async)]
fn open_project(app: AppHandle, path: String) -> Result<(), String> {
    let scene: Value = serde_json::from_slice(&std::fs::read(path).map_err(err)?).map_err(err)?;
    app.state::<App>().doc.lock().unwrap().apply("load", &json!({ "scene": scene }))?;
    changed(&app, "user");
    Ok(())
}

#[tauri::command(async)]
fn slice_scene(app: State<App>, settings: slice::Settings) -> Result<Value, String> {
    let scene = app.doc.lock().unwrap().scene.clone();
    let bodies: Vec<_> = scene.bodies()?.into_iter().map(|b| (b.color, b.mesh)).collect();
    let r = slice::slice(&scene.merged()?, &bodies, &settings)?;
    *app.sliced.lock().unwrap() = Some(r.gcode);
    Ok(json!({ "layers": r.layers, "minutes": r.minutes, "material": r.material, "layer": r.layer }))
}

/// Triangle counts and volume of the finished model.
#[tauri::command(async)]
fn model_info(app: State<App>) -> Result<Value, String> {
    let m = app.doc.lock().unwrap().scene.merged()?;
    let (lo, hi) = m.bounds();
    Ok(json!({ "triangles": m.t.len(), "volume": m.volume(), "size": [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] }))
}

#[tauri::command(async)]
fn drives() -> Vec<Value> {
    sysinfo::Disks::new_with_refreshed_list()
        .iter()
        .filter(|d| d.is_removable())
        .map(|d| json!({ "path": d.mount_point(), "name": d.name().to_string_lossy(), "free": d.available_space() }))
        .collect()
}

#[tauri::command(async)]
fn export_to_drive(app: State<App>, drive: String, format: String) -> Result<String, String> {
    if !drives().iter().any(|d| d["path"].as_str() == Some(&drive)) {
        return Err("that USB drive is not connected".into());
    }
    if !["stl", "3mf", "gcode"].contains(&format.as_str()) {
        return Err("unknown file type".into());
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(err)?.as_secs();
    let path = Path::new(&drive).join(format!("model2print-{stamp}.{format}"));
    write_model(&app, &path)?;
    Ok(path.display().to_string())
}

/// Exports a 3MF and hands it to an installed slicer (multicolour, flush options, Bambu cloud).
#[tauri::command(async)]
fn open_in_slicer(app: AppHandle) -> Result<String, String> {
    let candidates = [
        r"C:\Program Files\Bambu Studio\bambu-studio.exe",
        r"C:\Program Files\OrcaSlicer\orca-slicer.exe",
        r"C:\Program Files\Creality\Creality Print 6.0\CrealityPrint.exe",
        r"C:\Program Files\AnycubicSlicerNext\AnycubicSlicerNext.exe",
        "/usr/bin/bambu-studio",
        "/usr/bin/orca-slicer",
    ];
    let exe = candidates.iter().find(|c| Path::new(c).exists()).ok_or("no Bambu Studio or OrcaSlicer found")?;
    let dir = app.path().document_dir().map_err(err)?.join("Model2Print");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let file = dir.join("model.3mf");
    write_model(&app.state::<App>(), &file)?;
    std::process::Command::new(exe).arg(&file).spawn().map_err(err)?;
    Ok(Path::new(exe).file_stem().unwrap_or_default().to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn printer_list(app: State<App>) -> Vec<Printer> {
    app.printers()
}

#[tauri::command(async)]
fn printer_save(app: State<App>, printers: Vec<Printer>) -> Result<(), String> {
    for p in &printers {
        printers::check_host(&p.host)?;
    }
    for old in app.printers() {
        if !printers.contains(&old) {
            app.links.forget(&old.id);
        }
    }
    std::fs::write(app.data.join("printers.json"), serde_json::to_vec_pretty(&printers).map_err(err)?).map_err(err)
}

#[tauri::command(async)]
fn printer_status(app: State<App>, id: String) -> Result<Value, String> {
    printers::status(&app.printer(&id)?, &app.links)
}

#[tauri::command(async)]
fn printer_action(app: State<App>, id: String, action: String) -> Result<(), String> {
    printers::action(&app.printer(&id)?, &app.links, &action)
}

#[tauri::command(async)]
fn printer_send(app: State<App>, id: String, start: bool) -> Result<(), String> {
    let gcode = app.sliced.lock().unwrap().clone().ok_or("slice first")?;
    printers::upload(&app.printer(&id)?, "model2print.gcode", &gcode, start)
}

#[tauri::command(async)]
fn printer_camera(app: State<App>, id: String) -> Result<String, String> {
    printers::camera(&app.printer(&id)?)
}

#[tauri::command]
fn mcp_info(app: State<App>) -> Value {
    let url = format!("http://127.0.0.1:{MCP_PORT}/mcp");
    json!({ "url": url, "command": format!("claude mcp add --transport http model2print {url} --header \"Authorization: Bearer {}\"", app.token) })
}

/// Model files in the Downloads folder, newest first (MakerWorld, Printables, ...).
#[tauri::command(async)]
fn downloads(app: AppHandle) -> Result<Vec<Value>, String> {
    let dir = app.path().download_dir().map_err(err)?;
    let mut found = vec![];
    for base in [dir.clone(), dir.join("Model2Print")] {
        let Ok(entries) = std::fs::read_dir(base) else { continue };
        for e in entries.flatten() {
            let path = e.path();
            let ext = path.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_file() && (ext == "stl" || ext == "3mf") {
                let age = meta.modified().ok().and_then(|m| m.elapsed().ok()).map(|d| d.as_secs()).unwrap_or(u64::MAX);
                found.push((age, json!({ "path": path, "name": e.file_name().to_string_lossy(), "bytes": meta.len() })));
            }
        }
    }
    found.sort_by_key(|f| f.0);
    Ok(found.into_iter().take(60).map(|f| f.1).collect())
}

#[tauri::command(async)]
fn library_download(app: AppHandle, token: String, url: String, name: String) -> Result<String, String> {
    library::download(app.path().download_dir().map_err(err)?, &token, &url, &name)
}

/// MCP over HTTP, only on this computer and only with the token.
fn serve_mcp(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(server) = tiny_http::Server::http(("127.0.0.1", MCP_PORT)) else {
            eprintln!("MCP port {MCP_PORT} is already in use");
            return;
        };
        for mut req in server.incoming_requests() {
            let header = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_string());
            let state = app.state::<App>();
            let host = header("Host").unwrap_or_default();
            // A browser page always sends Origin, so this also blocks web pages from reaching the server.
            let local = header("Origin").is_none() && (host.starts_with("127.0.0.1") || host.starts_with("localhost"));
            let authorised = header("Authorization").as_deref() == Some(&format!("Bearer {}", state.token));
            let status = if !local { 403 } else if !authorised { 401 } else if req.method() != &tiny_http::Method::Post { 405 } else { 200 };
            if status != 200 {
                let _ = req.respond(tiny_http::Response::empty(status));
                continue;
            }
            let mut body = String::new();
            if req.as_reader().take(2_000_000).read_to_string(&mut body).is_err() {
                let _ = req.respond(tiny_http::Response::empty(400));
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(&body) else {
                let _ = req.respond(tiny_http::Response::empty(400));
                continue;
            };
            let (reply, did_change) = mcp::handle(&message, &mut state.doc.lock().unwrap());
            if did_change {
                changed(&app, "claude");
            }
            let json_type = tiny_http::Header::from_bytes("Content-Type", "application/json").expect("header");
            let _ = match reply {
                Some(r) => req.respond(tiny_http::Response::from_string(r.to_string()).with_header(json_type)),
                None => req.respond(tiny_http::Response::empty(202)),
            };
        }
    });
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let token = match std::fs::read_to_string(data.join("mcp-token")) {
                Ok(t) if t.len() == 48 => t,
                _ => {
                    let mut raw = [0u8; 24];
                    getrandom::getrandom(&mut raw).map_err(|e| e.to_string())?;
                    let t: String = raw.iter().map(|b| format!("{b:02x}")).collect();
                    std::fs::write(data.join("mcp-token"), &t)?;
                    t
                }
            };
            let mut doc = scene::Doc::default();
            if let Ok(saved) = std::fs::read(data.join("autosave.m2p")) {
                if let Ok(s) = serde_json::from_slice(&saved) {
                    doc.scene = s;
                }
            }
            app.manage(App { doc: Mutex::new(doc), sliced: Mutex::new(None), links: Links::default(), data, token });
            serve_mcp(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            view, op, import_model, add_mesh, export_file, open_project, slice_scene, model_info, drives, export_to_drive,
            open_in_slicer, printer_list, printer_save, printer_status, printer_action, printer_send, printer_camera,
            mcp_info, downloads, library::library_search, library::library_thing, library_download, font_bytes, add_benchy
        ])
        .run(tauri::generate_context!())
        .expect("error while running Model2Print");
}

/// A bold system font for text shapes (full Latin including German and Turkish).
#[tauri::command(async)]
fn font_bytes() -> Result<tauri::ipc::Response, String> {
    [
        r"C:\Windows\Fonts\arialbd.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
    ]
    .iter()
    .find_map(|p| std::fs::read(p).ok())
    .map(tauri::ipc::Response::new)
    .ok_or_else(|| "no system font found".into())
}
