//! STL and 3MF import/export.
use crate::mesh::Mesh;
use crate::scene::Body;
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};

const MAX_UNPACKED: u64 = 512 * 1024 * 1024;

pub fn to_stl(m: &Mesh) -> Vec<u8> {
    let mut out = vec![0u8; 80];
    out.extend((m.t.len() as u32).to_le_bytes());
    for t in &m.t {
        let [a, b, c] = t.map(|i| m.v[i as usize]);
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-12);
        for p in [n.map(|x| x / l), a, b, c] {
            for x in p {
                out.extend((x as f32).to_le_bytes());
            }
        }
        out.extend([0, 0]);
    }
    out
}

pub fn from_stl(data: &[u8]) -> Result<Mesh, String> {
    let mut m = Mesh::default();
    let binary = data.len() >= 84 && {
        let n = u32::from_le_bytes(data[80..84].try_into().unwrap()) as u64;
        data.len() as u64 == 84 + n * 50
    };
    if binary {
        for rec in data[84..].chunks_exact(50) {
            for k in 0..3 {
                let at = 12 + k * 12;
                let f = |o: usize| f32::from_le_bytes(rec[at + o..at + o + 4].try_into().unwrap()) as f64;
                m.v.push([f(0), f(4), f(8)]);
            }
        }
    } else {
        let text = std::str::from_utf8(data).map_err(|_| "not an STL file")?;
        for line in text.lines() {
            if let Some(rest) = line.trim().strip_prefix("vertex") {
                let p: Vec<f64> = rest.split_whitespace().filter_map(|x| x.parse().ok()).collect();
                if p.len() != 3 {
                    return Err("broken vertex line in STL".into());
                }
                m.v.push([p[0], p[1], p[2]]);
            }
        }
    }
    m.t = (0..m.v.len() as u32 / 3).map(|i| [i * 3, i * 3 + 1, i * 3 + 2]).collect();
    if m.t.is_empty() {
        return Err("the STL file contains no triangles".into());
    }
    if m.v.iter().flatten().any(|c| !c.is_finite()) {
        return Err("the STL file contains invalid numbers".into());
    }
    Ok(m.weld())
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Standard 3MF with one object and colour per body.
pub fn to_3mf(bodies: &[Body]) -> Result<Vec<u8>, String> {
    let mut model = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><model unit=\"millimeter\" xmlns=\"http://schemas.microsoft.com/3dmanufacturing/core/2015/02\"><resources><basematerials id=\"1\">",
    );
    for b in bodies {
        model += &format!("<base name=\"{}\" displaycolor=\"{}\"/>", xml(&b.name), xml(&b.color));
    }
    model += "</basematerials>";
    for (i, b) in bodies.iter().enumerate() {
        model += &format!("<object id=\"{}\" name=\"{}\" type=\"model\" pid=\"1\" pindex=\"{i}\"><mesh><vertices>", i + 2, xml(&b.name));
        for p in &b.mesh.v {
            model += &format!("<vertex x=\"{:.5}\" y=\"{:.5}\" z=\"{:.5}\"/>", p[0], p[1], p[2]);
        }
        model += "</vertices><triangles>";
        for t in &b.mesh.t {
            model += &format!("<triangle v1=\"{}\" v2=\"{}\" v3=\"{}\"/>", t[0], t[1], t[2]);
        }
        model += "</triangles></mesh></object>";
    }
    model += "</resources><build>";
    for i in 0..bodies.len() {
        model += &format!("<item objectid=\"{}\"/>", i + 2);
    }
    model += "</build></model>";

    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opt = zip::write::SimpleFileOptions::default();
    for (name, body) in [
        ("[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"model\" ContentType=\"application/vnd.ms-package.3dmanufacturing-3dmodel+xml\"/></Types>".to_string()),
        ("_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Target=\"/3D/3dmodel.model\" Id=\"rel0\" Type=\"http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel\"/></Relationships>".to_string()),
        ("3D/3dmodel.model", model),
    ] {
        zip.start_file(name, opt).map_err(|e| e.to_string())?;
        zip.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

type Affine = [f64; 12];
const IDENTITY: Affine = [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.];

fn affine(s: Option<&str>) -> Affine {
    let v: Vec<f64> = s.unwrap_or("").split_whitespace().filter_map(|x| x.parse().ok()).collect();
    v.try_into().unwrap_or(IDENTITY)
}

fn apply(a: &Affine, p: [f64; 3]) -> [f64; 3] {
    [0, 1, 2].map(|i| p[0] * a[i] + p[1] * a[3 + i] + p[2] * a[6 + i] + a[9 + i])
}

struct Part {
    mesh: Mesh,
    components: Vec<(String, String, Affine)>,
}

fn attr<'a>(n: roxmltree::Node<'a, '_>, name: &str) -> Option<&'a str> {
    n.attributes().find(|a| a.name() == name).map(|a| a.value())
}

fn place(parts: &HashMap<(String, String), Part>, key: &(String, String), t: &Affine, depth: u32, out: &mut Mesh) {
    let Some(part) = parts.get(key) else { return };
    if depth > 8 || out.t.len() > 3_000_000 {
        return;
    }
    let mut m = part.mesh.clone();
    m.v.iter_mut().for_each(|p| *p = apply(t, *p));
    out.append(&m);
    for (path, id, local) in &part.components {
        let mut combined = [0.0; 12];
        for r in 0..4 {
            let row = [local[r * 3], local[r * 3 + 1], local[r * 3 + 2]];
            for c in 0..3 {
                combined[r * 3 + c] = row[0] * t[c] + row[1] * t[3 + c] + row[2] * t[6 + c] + if r == 3 { t[9 + c] } else { 0.0 };
            }
        }
        place(parts, &(path.clone(), id.clone()), &combined, depth + 1, out);
    }
}

/// Reads all build items of a 3MF, including the split-file layout Bambu Studio writes.
pub fn from_3mf(data: &[u8]) -> Result<Mesh, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(data)).map_err(|e| e.to_string())?;
    let mut parts = HashMap::new();
    let mut items = vec![];
    let mut total = 0u64;
    for i in 0..zip.len() {
        let file = zip.by_index(i).map_err(|e| e.to_string())?;
        let path = format!("/{}", file.name());
        if !path.ends_with(".model") {
            continue;
        }
        let mut text = String::new();
        file.take(MAX_UNPACKED).read_to_string(&mut text).map_err(|e| e.to_string())?;
        total += text.len() as u64;
        if total >= MAX_UNPACKED {
            return Err("3MF is too large".into());
        }
        let doc = roxmltree::Document::parse(&text).map_err(|e| e.to_string())?;
        for obj in doc.descendants().filter(|n| n.has_tag_name_local("object")) {
            let mut part = Part { mesh: Mesh::default(), components: vec![] };
            for n in obj.descendants() {
                let num = |k: &str| attr(n, k).and_then(|v| v.parse::<f64>().ok()).filter(|v| v.is_finite()).unwrap_or(0.0);
                match n.tag_name().name() {
                    "vertex" => part.mesh.v.push([num("x"), num("y"), num("z")]),
                    "triangle" => part.mesh.t.push([num("v1") as u32, num("v2") as u32, num("v3") as u32]),
                    "component" => part.components.push((
                        attr(n, "path").map(str::to_string).unwrap_or_else(|| path.clone()),
                        attr(n, "objectid").unwrap_or("").to_string(),
                        affine(attr(n, "transform")),
                    )),
                    _ => {}
                }
            }
            let nv = part.mesh.v.len() as u32;
            part.mesh.t.retain(|t| t.iter().all(|&i| i < nv));
            parts.insert((path.clone(), attr(obj, "id").unwrap_or("").to_string()), part);
        }
        for n in doc.descendants().filter(|n| n.tag_name().name() == "item") {
            items.push(((path.clone(), attr(n, "objectid").unwrap_or("").to_string()), affine(attr(n, "transform"))));
        }
    }
    let mut out = Mesh::default();
    for (key, t) in items {
        place(&parts, &key, &t, 0, &mut out);
    }
    if out.is_empty() {
        return Err("the 3MF file contains no model".into());
    }
    Ok(out.weld())
}

trait LocalName {
    fn has_tag_name_local(&self, name: &str) -> bool;
}
impl LocalName for roxmltree::Node<'_, '_> {
    fn has_tag_name_local(&self, name: &str) -> bool {
        self.is_element() && self.tag_name().name() == name
    }
}
