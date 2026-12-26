//! One search over several free model sources, using only their public interfaces.
//! MakerWorld and Printables offer none, so they are not queried here.
use serde_json::{json, Value};
use std::io::Read;
use std::sync::OnceLock;
use std::time::Duration;

const AGENT: &str = concat!("Model2Print/", env!("CARGO_PKG_VERSION"));
const NASA_RAW: &str = "https://raw.githubusercontent.com/nasa/NASA-3D-Resources/master/";
const MAX_FILE: u64 = 300 * 1024 * 1024;

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn get(url: &str, token: Option<&str>) -> Result<Value, String> {
    let mut request = ureq::get(url).set("User-Agent", AGENT).timeout(Duration::from_secs(25));
    if let Some(t) = token {
        request = request.set("Authorization", &format!("Bearer {t}"));
    }
    let value: Value = request.call().map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())?;
    match value["error"]["info"].as_str() {
        Some(info) => Err(info.to_string()),
        None => Ok(value),
    }
}

fn plain(html: &str) -> String {
    let mut inside = false;
    let text: String = html
        .chars()
        .filter(|&c| {
            inside = (inside || c == '<') && c != '>';
            !inside && c != '>'
        })
        .collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(600).collect()
}

fn wikimedia(query: &str) -> Result<Vec<Value>, String> {
    let search = encode(format!("filemime:application/sla {query}").trim());
    let url = format!(
        "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch={search}&gsrnamespace=6&gsrlimit=30\
         &prop=imageinfo&iiprop=url%7Csize%7Cuser%7Cextmetadata&iiurlwidth=420&iiextmetadatafilter=LicenseShortName%7CImageDescription"
    );
    let found = get(&url, None)?;
    let mut pages: Vec<&Value> = found["query"]["pages"].as_object().map(|m| m.values().collect()).unwrap_or_default();
    pages.sort_by_key(|p| p["index"].as_u64());
    Ok(pages
        .into_iter()
        .filter_map(|p| {
            let info = &p["imageinfo"][0];
            let title = p["title"].as_str()?.trim_start_matches("File:");
            let meta = &info["extmetadata"];
            Some(json!({
                "source": "Wikimedia",
                "id": p["pageid"],
                "name": title.trim_end_matches(".stl").trim_end_matches(".STL"),
                "thumb": info["thumburl"],
                "author": info["user"],
                "license": meta["LicenseShortName"]["value"],
                "description": plain(meta["ImageDescription"]["value"].as_str().unwrap_or("")),
                "page": info["descriptionurl"],
                "files": [{ "name": title, "url": info["url"], "size": info["size"] }],
            }))
        })
        .collect())
}

/// File list of NASA's public 3D collection, fetched once per app start.
fn nasa_files() -> Result<&'static Vec<(String, u64)>, String> {
    static FILES: OnceLock<Vec<(String, u64)>> = OnceLock::new();
    if let Some(files) = FILES.get() {
        return Ok(files);
    }
    let tree = get("https://api.github.com/repos/nasa/NASA-3D-Resources/git/trees/master?recursive=1", None)?;
    let files: Vec<(String, u64)> = tree["tree"]
        .as_array()
        .ok_or("unexpected answer")?
        .iter()
        .filter_map(|t| Some((t["path"].as_str()?.to_string(), t["size"].as_u64().unwrap_or(0))))
        .collect();
    Ok(FILES.get_or_init(|| files))
}

fn nasa(query: &str) -> Result<Vec<Value>, String> {
    let files = nasa_files()?;
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
    let link = |path: &str| format!("{NASA_RAW}{}", path.split('/').map(encode).collect::<Vec<_>>().join("/"));
    Ok(files
        .iter()
        .filter(|(p, _)| p.to_lowercase().ends_with(".stl"))
        .filter(|(p, _)| words.iter().all(|w| p.to_lowercase().contains(w)))
        .take(30)
        .map(|(path, size)| {
            let (folder, file) = path.rsplit_once('/').unwrap_or(("", path));
            let picture = files.iter().find(|(p, _)| {
                let l = p.to_lowercase();
                p.rsplit_once('/').map(|x| x.0) == Some(folder) && [".png", ".jpg", ".jpeg"].iter().any(|e| l.ends_with(e))
            });
            let name = &file[..file.len() - 4];
            json!({
                "source": "NASA",
                "id": path,
                "name": name,
                "thumb": picture.map(|(p, _)| link(p)),
                "author": "NASA",
                "license": "NASA media usage guidelines",
                "description": folder,
                "page": "https://github.com/nasa/NASA-3D-Resources",
                "files": [{ "name": file, "url": link(path), "size": size }],
            })
        })
        .collect())
}

fn thingiverse(query: &str, token: &str) -> Result<Vec<Value>, String> {
    let path = if query.is_empty() {
        "/popular?per_page=30".to_string()
    } else {
        format!("/search/{}?type=things&per_page=30", encode(query))
    };
    let found = get(&format!("https://api.thingiverse.com{path}"), Some(token))?;
    let list = found["hits"].as_array().or(found.as_array()).cloned().unwrap_or_default();
    Ok(list
        .into_iter()
        .map(|t| {
            json!({
                "source": "Thingiverse",
                "id": t["id"],
                "name": t["name"],
                "thumb": if t["preview_image"].is_string() { t["preview_image"].clone() } else { t["thumbnail"].clone() },
                "author": t["creator"]["name"],
                "page": t["public_url"],
            })
        })
        .collect())
}

/// Asks every source at the same time. One that fails is named, the others still answer.
#[tauri::command(async)]
pub fn library_search(token: String, query: String) -> Value {
    let query: String = query.trim().chars().take(100).collect();
    let answers = std::thread::scope(|s| {
        let a = s.spawn(|| ("NASA", nasa(&query)));
        let b = s.spawn(|| ("Wikimedia", wikimedia(&query)));
        let c = (!token.is_empty()).then(|| s.spawn(|| ("Thingiverse", thingiverse(&query, &token))));
        [Some(a), Some(b), c].into_iter().flatten().filter_map(|h| h.join().ok()).collect::<Vec<_>>()
    });
    let mut lists = vec![];
    let mut failed = vec![];
    for (name, answer) in answers {
        match answer {
            Ok(list) => lists.push(list),
            Err(_) => failed.push(name),
        }
    }
    // Take turns so every source is visible at the top.
    let longest = lists.iter().map(Vec::len).max().unwrap_or(0);
    let hits: Vec<&Value> = (0..longest).flat_map(|i| lists.iter().filter_map(move |l| l.get(i))).collect();
    json!({ "hits": hits, "failed": failed })
}

/// Description and files of one Thingiverse model.
#[tauri::command(async)]
pub fn library_thing(token: String, id: u64) -> Result<Value, String> {
    let thing = get(&format!("https://api.thingiverse.com/things/{id}"), Some(&token))?;
    let files = get(&format!("https://api.thingiverse.com/things/{id}/files"), Some(&token))?;
    let files: Vec<Value> = files
        .as_array()
        .into_iter()
        .flatten()
        .map(|f| json!({ "name": f["name"], "url": f["download_url"], "size": f["size"] }))
        .collect();
    Ok(json!({ "description": plain(thing["description"].as_str().unwrap_or("")), "license": thing["license"], "files": files }))
}

/// Saves a model file into Downloads/Model2Print.
pub fn download(downloads: std::path::PathBuf, token: &str, url: &str, name: &str) -> Result<String, String> {
    let thingiverse = url.starts_with("https://api.thingiverse.com/");
    if !thingiverse && !url.starts_with("https://upload.wikimedia.org/") && !url.starts_with(NASA_RAW) {
        return Err("unexpected download address".into());
    }
    let safe: String = name.chars().filter(|c| c.is_alphanumeric() || " ._-()".contains(*c)).collect();
    let lower = safe.to_lowercase();
    if safe.starts_with('.') || !(lower.ends_with(".stl") || lower.ends_with(".3mf")) {
        return Err("only STL and 3MF files are downloaded".into());
    }
    let mut request = ureq::get(url).set("User-Agent", AGENT);
    if thingiverse {
        request = request.set("Authorization", &format!("Bearer {token}"));
    }
    let mut data = vec![];
    request.call().map_err(|e| e.to_string())?.into_reader().take(MAX_FILE + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_FILE {
        return Err("file is larger than 300 MB".into());
    }
    let dir = downloads.join("Model2Print");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(safe);
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}
