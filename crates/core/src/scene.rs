//! The scene is the single source of truth. The UI and Claude (MCP) both change it through `Doc::apply`.
use crate::mesh::{rounded_prism, extrude, gear_outline, heart_outline, ngon, revolve, spring, star_outline, thread, Mesh};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const SHAPES: [&str; 18] = [
    "box", "roundbox", "cylinder", "tube", "cone", "pyramid", "prism", "sphere", "torus", "wedge", "extrude",
    "revolve", "gear", "thread", "spring", "star", "heart", "mesh",
];

/// A bore that belongs to an object, so it moves, turns and copies with it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Drill {
    /// Entry point as a fraction of the object size (-0.5..0.5), so it stays in place when resized.
    pub at: [f64; 3],
    /// Direction into the material, in the object's own frame.
    pub dir: [f64; 3],
    /// Millimetres. The diameter never scales with the object.
    pub diameter: f64,
    /// Millimetres, 0 means all the way through.
    pub depth: f64,
    /// Counterbore for screw heads, 0 means none.
    pub head_diameter: f64,
    pub head_depth: f64,
}

/// Cylinder starting just outside `at` and running `depth` mm along `dir`.
fn cutter(at: [f64; 3], dir: [f64; 3], diameter: f64, depth: f64) -> Result<Mesh, String> {
    let norm = |v: [f64; 3]| {
        let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-12);
        v.map(|c| c / l)
    };
    let cross = |a: [f64; 3], b: [f64; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let w = norm(dir);
    let u = norm(cross(if w[2].abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] }, w));
    let v = cross(w, u);
    // Start a little outside the face so no paper-thin skin is left over.
    let over = 0.5;
    let mut m = extrude(&ngon(64), 1.0)?;
    for p in &mut m.v {
        let (x, y, t) = (p[0] * diameter, p[1] * diameter, (p[2] + 0.5) * (depth + over) - over);
        *p = [0, 1, 2].map(|i| at[i] + u[i] * x + v[i] * y + w[i] * t);
    }
    Ok(m)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Object {
    pub id: u32,
    pub name: String,
    pub shape: String,
    /// Outer dimensions in mm (width X, depth Y, height Z) before rotation.
    pub size: [f64; 3],
    /// Centre in mm.
    pub position: [f64; 3],
    /// Degrees, applied X then Y then Z.
    pub rotation: [f64; 3],
    pub color: String,
    pub hole: bool,
    /// A hole with a group only cuts solids of that group, without one it cuts everything.
    pub group: u32,
    pub segments: usize,
    /// Wall (tube), corner radius (roundbox) or tube thickness (torus) in mm.
    pub radius: f64,
    /// Gear teeth, star points or spring turns.
    pub count: usize,
    pub mirror: [bool; 3],
    pub locked: bool,
    pub hidden: bool,
    /// Outline for extrude [x,y] or profile for revolve [radius,z].
    pub points: Vec<[f64; 2]>,
    pub drills: Vec<Drill>,
    /// Edge rounding in mm for box, roundbox, cylinder and prism.
    pub edge: f64,
    /// Flat 45 degree bevel instead of a round edge.
    pub chamfer: bool,
    #[serde(skip_serializing_if = "Mesh::is_empty")]
    pub mesh: Mesh,
}

impl Default for Object {
    fn default() -> Self {
        Object {
            id: 0,
            name: String::new(),
            shape: "box".into(),
            size: [20.0; 3],
            position: [0.0, 0.0, 10.0],
            rotation: [0.0; 3],
            color: "#4f8a8b".into(),
            hole: false,
            group: 0,
            segments: 64,
            radius: 2.0,
            count: 16,
            mirror: [false; 3],
            locked: false,
            hidden: false,
            points: vec![],
            drills: vec![],
            edge: 0.0,
            chamfer: false,
            mesh: Mesh::default(),
        }
    }
}

/// Scales points so they span -0.5..0.5 on the given axis.
fn normalise(p: &mut [[f64; 2]], axis: usize) {
    let lo = p.iter().map(|q| q[axis]).fold(f64::MAX, f64::min);
    let hi = p.iter().map(|q| q[axis]).fold(f64::MIN, f64::max);
    for q in p {
        q[axis] = (q[axis] - lo) / (hi - lo).max(1e-9) - 0.5;
    }
}

impl Object {
    /// Mesh in its own frame with the requested outer size, centred on the origin.
    fn base(&self) -> Result<Mesh, String> {
        let [w, d, h] = self.size;
        let seg = self.segments.clamp(3, 360);
        let square = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
        if self.edge > 0.0 && matches!(self.shape.as_str(), "box" | "roundbox" | "cylinder" | "prism") {
            let mut outline: Vec<[f64; 2]> = match self.shape.as_str() {
                "cylinder" => ngon(seg),
                "prism" => ngon(seg.min(12)),
                _ => square.to_vec(),
            };
            normalise(&mut outline, 0);
            normalise(&mut outline, 1);
            outline.iter_mut().for_each(|p| *p = [p[0] * w, p[1] * d]);
            let corner = if self.shape == "roundbox" { self.radius.max(self.edge) } else { self.edge };
            return rounded_prism(&outline, h, corner, self.edge, self.chamfer);
        }
        // A polygon does not reach 0.5 on every side by itself, so stretch it to the exact size.
        let round = |n: usize| {
            let mut p = ngon(n);
            normalise(&mut p, 0);
            normalise(&mut p, 1);
            p
        };
        let unit = match self.shape.as_str() {
            "box" => extrude(&square, 1.0)?,
            "cylinder" => extrude(&round(seg), 1.0)?,
            "cone" => extrude(&round(seg), 0.0)?,
            "prism" => extrude(&round(seg.min(12)), 1.0)?,
            "pyramid" => extrude(&if seg > 12 { square.to_vec() } else { round(seg) }, 0.0)?,
            "sphere" => {
                let n = (seg / 2).max(4);
                let arc: Vec<[f64; 2]> = (0..=n)
                    .map(|i| {
                        let a = std::f64::consts::PI * (i as f64 / n as f64 - 0.5);
                        let r = if i == 0 || i == n { 0.0 } else { 0.5 * a.cos() };
                        [r, 0.5 * a.sin()]
                    })
                    .collect();
                revolve(&arc, seg)?
            }
            "tube" => {
                let inner = (0.5 - self.radius / w).clamp(0.01, 0.49);
                revolve(&[[inner, -0.5], [0.5, -0.5], [0.5, 0.5], [inner, 0.5]], seg)?
            }
            "torus" => {
                let r = (self.radius / w / 2.0).clamp(0.01, 0.24);
                let ring: Vec<[f64; 2]> = (0..32)
                    .map(|i| {
                        let a = std::f64::consts::TAU * i as f64 / 32.0;
                        [0.5 - r + r * a.cos(), 0.5 * a.sin()]
                    })
                    .collect();
                revolve(&ring, seg)?
            }
            "wedge" => Mesh {
                v: vec![
                    [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5],
                    [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5],
                ],
                t: vec![[0, 2, 1], [0, 3, 2], [0, 1, 4], [3, 5, 2], [0, 4, 5], [0, 5, 3], [1, 2, 5], [1, 5, 4]],
            },
            "roundbox" => {
                let r = self.radius.clamp(0.01, w.min(d) / 2.0 - 0.001);
                let n = (seg / 4).max(2);
                let mut p = vec![];
                for (cx, cy, start) in [(1.0, 1.0, 0.0), (-1.0, 1.0, 90.0), (-1.0, -1.0, 180.0), (1.0, -1.0, 270.0)] {
                    for i in 0..=n {
                        let a = (start + 90.0 * i as f64 / n as f64).to_radians();
                        p.push([(cx * (w / 2.0 - r) + r * a.cos()) / w, (cy * (d / 2.0 - r) + r * a.sin()) / d]);
                    }
                }
                extrude(&p, 1.0)?
            }
            "gear" | "star" | "heart" => {
                let mut p = match self.shape.as_str() {
                    "gear" => gear_outline(self.count),
                    "star" => star_outline(self.count),
                    _ => heart_outline(seg),
                };
                normalise(&mut p, 0);
                normalise(&mut p, 1);
                let body = extrude(&p, 1.0)?;
                if self.shape == "gear" && self.radius > 0.0 {
                    let mut bore = extrude(&ngon(seg), 1.0)?;
                    let b = self.radius.min(w.min(d) * 0.6);
                    bore.v.iter_mut().for_each(|q| *q = [q[0] * b / w, q[1] * b / d, q[2] * 1.5]);
                    body.subtract(&bore)?
                } else {
                    body
                }
            }
            "thread" | "spring" => {
                let mut m = if self.shape == "thread" {
                    thread(w, h, self.radius, seg)
                } else {
                    spring(w, h, self.radius, self.count, seg)
                };
                let (lo, hi) = m.bounds();
                for q in &mut m.v {
                    for i in 0..3 {
                        q[i] = (q[i] - (lo[i] + hi[i]) / 2.0) / (hi[i] - lo[i]).max(1e-9);
                    }
                }
                m
            }
            "extrude" => {
                let mut p = self.points.clone();
                normalise(&mut p, 0);
                normalise(&mut p, 1);
                extrude(&p, 1.0)?
            }
            "revolve" => {
                let mut p = self.points.clone();
                let rmax = p.iter().map(|q| q[0]).fold(0.0, f64::max).max(1e-9);
                if p.iter().any(|q| q[0] < 0.0) {
                    return Err("revolve radius must not be negative".into());
                }
                p.iter_mut().for_each(|q| q[0] *= 0.5 / rmax);
                normalise(&mut p, 1);
                revolve(&p, seg)?
            }
            "mesh" => {
                let (lo, hi) = self.mesh.bounds();
                let mut m = self.mesh.clone();
                for p in &mut m.v {
                    for i in 0..3 {
                        p[i] = (p[i] - (lo[i] + hi[i]) / 2.0) / (hi[i] - lo[i]).max(1e-9);
                    }
                }
                m
            }
            s => return Err(format!("unknown shape '{s}', expected one of {}", SHAPES.join(", "))),
        };
        let mut m = unit;
        for p in &mut m.v {
            *p = [p[0] * w, p[1] * d, p[2] * h];
        }
        Ok(m)
    }

    /// Sized and mirrored, but not yet rotated or moved.
    pub fn local(&self) -> Result<Mesh, String> {
        let mut m = self.base()?;
        let through = self.size.iter().map(|s| s * s).sum::<f64>().sqrt() + 1.0;
        for d in &self.drills {
            let at = [0, 1, 2].map(|i| d.at[i] * self.size[i]);
            let depth = if d.depth > 0.0 { d.depth } else { through };
            m = m.subtract(&cutter(at, d.dir, d.diameter, depth)?)?;
            if d.head_diameter > d.diameter && d.head_depth > 0.0 {
                m = m.subtract(&cutter(at, d.dir, d.head_diameter, d.head_depth)?)?;
            }
        }
        if m.is_empty() {
            return Err("the bores would remove the whole part".into());
        }
        for i in 0..3 {
            if self.mirror[i] {
                m.v.iter_mut().for_each(|p| p[i] = -p[i]);
                m.flip();
            }
        }
        Ok(m)
    }

    /// Mesh placed in the scene.
    pub fn world(&self) -> Result<Mesh, String> {
        let mut m = self.local()?;
        let [rx, ry, rz] = self.rotation.map(f64::to_radians);
        for p in &mut m.v {
            let [mut x, mut y, mut z] = *p;
            (y, z) = (y * rx.cos() - z * rx.sin(), y * rx.sin() + z * rx.cos());
            (x, z) = (x * ry.cos() + z * ry.sin(), -x * ry.sin() + z * ry.cos());
            (x, y) = (x * rz.cos() - y * rz.sin(), x * rz.sin() + y * rz.cos());
            *p = [x + self.position[0], y + self.position[1], z + self.position[2]];
        }
        Ok(m)
    }

    fn validate(&self) -> Result<(), String> {
        if self.size.iter().any(|&s| !s.is_finite() || s <= 0.0 || s > 5000.0) {
            return Err("size values must be between 0 and 5000 mm".into());
        }
        if self.position.iter().chain(&self.rotation).any(|v| !v.is_finite()) {
            return Err("position and rotation must be numbers".into());
        }
        let bad = |d: &Drill| {
            !(d.diameter > 0.0 && d.diameter <= 1000.0 && d.depth >= 0.0 && d.head_diameter >= 0.0 && d.head_depth >= 0.0)
                || d.dir.iter().map(|c| c * c).sum::<f64>() < 1e-9
                || d.at.iter().chain(&d.dir).any(|v| !v.is_finite())
        };
        if self.drills.len() > 100 || self.drills.iter().any(bad) {
            return Err("a bore needs a positive diameter and a direction".into());
        }
        self.world().map(|_| ())
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Scene {
    pub objects: Vec<Object>,
    pub next_id: u32,
}

/// A finished, printable body with its colour.
pub struct Body {
    pub name: String,
    pub color: String,
    pub mesh: Mesh,
}

impl Scene {
    /// Applies holes. Where solids overlap, the earlier one keeps the volume so colours never overlap.
    pub fn bodies(&self) -> Result<Vec<Body>, String> {
        let mut holes = vec![];
        for o in self.objects.iter().filter(|o| o.hole && !o.hidden) {
            holes.push((o.group, o.world()?));
        }
        let mut used = Mesh::default();
        let mut out = vec![];
        for o in self.objects.iter().filter(|o| !o.hole && !o.hidden) {
            let full = o.world()?;
            let mut m = full.clone();
            for (g, h) in &holes {
                if *g == 0 || *g == o.group {
                    m = m.subtract(h).map_err(|e| format!("{}: {e}", o.name))?;
                }
            }
            let visible = m.subtract(&used).map_err(|e| format!("{}: {e}", o.name))?;
            used = used.union(&m).map_err(|e| format!("{}: {e}", o.name))?;
            if !visible.is_empty() {
                out.push(Body { name: o.name.clone(), color: o.color.clone(), mesh: visible });
            }
        }
        Ok(out)
    }

    pub fn merged(&self) -> Result<Mesh, String> {
        let mut all = Mesh::default();
        for b in self.bodies()? {
            all = all.union(&b.mesh)?;
        }
        Ok(all)
    }
}

#[derive(Default)]
pub struct Doc {
    pub scene: Scene,
    undo: Vec<Scene>,
    redo: Vec<Scene>,
    /// Set before `apply`: changes that carry the same step are undone together.
    pub step: Option<u64>,
    last_step: Option<u64>,
}

fn id_of(args: &Value) -> Result<u32, String> {
    args["id"].as_u64().map(|v| v as u32).ok_or_else(|| "'id' is required".into())
}

fn ids_of(args: &Value) -> Result<Vec<u32>, String> {
    serde_json::from_value(args["ids"].clone()).map_err(|_| "'ids' (list of object ids) is required".into())
}

/// Wraps a finished world-space mesh as an object that stays where it is.
pub fn from_mesh(id: u32, name: String, color: String, mesh: Mesh) -> Object {
    let (lo, hi) = mesh.bounds();
    Object {
        id,
        name,
        color,
        shape: "mesh".into(),
        size: [0, 1, 2].map(|i| (hi[i] - lo[i]).max(0.001)),
        position: [0, 1, 2].map(|i| (lo[i] + hi[i]) / 2.0),
        mesh,
        ..Object::default()
    }
}

/// Overlays the given fields on an object. Unknown fields are rejected.
fn patch(base: &Object, args: &Value) -> Result<Object, String> {
    let mut v = serde_json::to_value(base).map_err(|e| e.to_string())?;
    let fields = args.as_object().ok_or("arguments must be an object")?;
    for (k, val) in fields {
        v[k] = val.clone();
    }
    v["id"] = json!(base.id);
    serde_json::from_value(v).map_err(|e| e.to_string())
}

impl Doc {
    fn commit(&mut self, next: Scene, step: Option<u64>) {
        let same = step.is_some() && step == self.last_step && !self.undo.is_empty();
        self.last_step = step;
        if same {
            self.scene = next;
            self.redo.clear();
            return;
        }
        self.undo.push(std::mem::replace(&mut self.scene, next));
        // Imported meshes are large, so the history is also limited by triangles.
        let weight = |s: &Scene| s.objects.iter().map(|o| o.mesh.t.len()).sum::<usize>();
        let mut total: usize = self.undo.iter().map(weight).sum();
        while self.undo.len() > 100 || (total > 3_000_000 && self.undo.len() > 5) {
            total -= weight(&self.undo.remove(0));
        }
        self.redo.clear();
    }

    /// Returns a short result describing what changed.
    pub fn apply(&mut self, op: &str, args: &Value) -> Result<Value, String> {
        let step = self.step.take();
        let mut s = self.scene.clone();
        let result = match op {
            "add" => {
                s.next_id += 1;
                let base = Object { id: s.next_id, ..Object::default() };
                let mut o = patch(&base, args)?;
                if args.get("position").is_none() {
                    o.position[2] = o.size[2] / 2.0;
                }
                if o.name.is_empty() {
                    o.name = format!("{} {}", o.shape, o.id);
                }
                o.validate()?;
                let id = o.id;
                s.objects.push(o);
                json!({ "id": id })
            }
            "update" => {
                let id = id_of(args)?;
                let i = s.objects.iter().position(|o| o.id == id).ok_or("no object with that id")?;
                let o = patch(&s.objects[i], args)?;
                o.validate()?;
                s.objects[i] = o;
                json!({ "id": id })
            }
            "delete" => {
                let id = id_of(args)?;
                let before = s.objects.len();
                s.objects.retain(|o| o.id != id);
                if s.objects.len() == before {
                    return Err("no object with that id".into());
                }
                json!({ "deleted": id })
            }
            "duplicate" => {
                let id = id_of(args)?;
                let mut o = s.objects.iter().find(|o| o.id == id).ok_or("no object with that id")?.clone();
                s.next_id += 1;
                o.id = s.next_id;
                o.name = format!("{} {}", o.shape, o.id);
                o.position[0] += o.size[0] + 5.0;
                let new_id = o.id;
                s.objects.push(o);
                json!({ "id": new_id })
            }
            "simplify" => {
                let id = id_of(args)?;
                let keep = args["keep"].as_f64().ok_or("'keep' (0.01-1) is required")?;
                let o = s.objects.iter_mut().find(|o| o.id == id).ok_or("no object with that id")?;
                let before = o.world()?.t.len();
                let mut m = if o.shape == "mesh" { o.mesh.clone() } else { return Err("only imported meshes can be simplified".into()) };
                m = m.simplify(keep);
                o.mesh = m;
                let after = o.mesh.t.len();
                json!({ "before": before, "after": after })
            }
            "drop" => {
                let ids = ids_of(args)?;
                for o in s.objects.iter_mut().filter(|o| ids.contains(&o.id)) {
                    let z = o.world()?.bounds().0[2];
                    o.position[2] -= z;
                }
                json!({ "dropped": ids })
            }
            "align" => {
                let ids = ids_of(args)?;
                let axis = args["axis"].as_u64().filter(|&a| a < 3).ok_or("'axis' must be 0, 1 or 2")? as usize;
                let mode = args["mode"].as_str().unwrap_or("center");
                let mut boxes = vec![];
                for o in s.objects.iter().filter(|o| ids.contains(&o.id)) {
                    let (lo, hi) = o.world()?.bounds();
                    boxes.push((o.id, lo[axis], hi[axis]));
                }
                let lo = boxes.iter().map(|b| b.1).fold(f64::MAX, f64::min);
                let hi = boxes.iter().map(|b| b.2).fold(f64::MIN, f64::max);
                for (id, a, b) in boxes {
                    let delta = match mode {
                        "min" => lo - a,
                        "max" => hi - b,
                        _ => (lo + hi) / 2.0 - (a + b) / 2.0,
                    };
                    if let Some(o) = s.objects.iter_mut().find(|o| o.id == id) {
                        o.position[axis] += delta;
                    }
                }
                json!({ "aligned": ids })
            }
            "array" => {
                let id = id_of(args)?;
                let count = args["count"].as_u64().filter(|c| (2..=200).contains(c)).ok_or("'count' must be 2-200")?;
                let source = s.objects.iter().find(|o| o.id == id).ok_or("no object with that id")?.clone();
                let circular = args["mode"].as_str() == Some("circle");
                let step: [f64; 3] = serde_json::from_value(args["step"].clone()).unwrap_or([source.size[0] + 5.0, 0.0, 0.0]);
                let center: [f64; 2] = serde_json::from_value(args["center"].clone()).unwrap_or([0.0, 0.0]);
                let mut ids = vec![];
                for n in 1..count {
                    let mut o = source.clone();
                    s.next_id += 1;
                    o.id = s.next_id;
                    o.name = format!("{} {}", o.shape, o.id);
                    if circular {
                        let turn = 360.0 * n as f64 / count as f64;
                        let (sin, cos) = turn.to_radians().sin_cos();
                        let (x, y) = (source.position[0] - center[0], source.position[1] - center[1]);
                        o.position[0] = center[0] + x * cos - y * sin;
                        o.position[1] = center[1] + x * sin + y * cos;
                        o.rotation[2] += turn;
                    } else {
                        for i in 0..3 {
                            o.position[i] += step[i] * n as f64;
                        }
                    }
                    ids.push(o.id);
                    s.objects.push(o);
                }
                json!({ "ids": ids })
            }
            "arrange" => {
                // Shelf packing on the plate, biggest first.
                let width = args["width"].as_f64().unwrap_or(220.0).clamp(50.0, 2000.0);
                let gap = 4.0;
                let mut boxes = vec![];
                for o in s.objects.iter().filter(|o| !o.hole && !o.hidden && !o.locked) {
                    let (lo, hi) = o.world()?.bounds();
                    boxes.push((o.id, hi[0] - lo[0], hi[1] - lo[1], lo));
                }
                boxes.sort_by(|a, b| b.2.total_cmp(&a.2));
                let (mut x, mut y, mut row) = (0.0, 0.0, 0.0f64);
                let mut placed = vec![];
                for (id, w, d, lo) in boxes {
                    if x + w > width && x > 0.0 {
                        x = 0.0;
                        y += row + gap;
                        row = 0.0;
                    }
                    placed.push((id, x - lo[0], y - lo[1], -lo[2], x + w, y + d));
                    x += w + gap;
                    row = row.max(d);
                }
                let w = placed.iter().map(|p| p.4).fold(0.0, f64::max);
                let d = placed.iter().map(|p| p.5).fold(0.0, f64::max);
                for p in &placed {
                    if let Some(o) = s.objects.iter_mut().find(|o| o.id == p.0) {
                        o.position[0] += p.1 - w / 2.0;
                        o.position[1] += p.2 - d / 2.0;
                        o.position[2] += p.3;
                    }
                }
                json!({ "arranged": placed.len() })
            }
            "merge" => {
                let ids = ids_of(args)?;
                let chosen = Scene { objects: s.objects.iter().filter(|o| ids.contains(&o.id)).cloned().collect(), next_id: 0 };
                let color = chosen.objects.iter().find(|o| !o.hole).ok_or("select at least one solid")?.color.clone();
                let mesh = chosen.merged()?;
                if mesh.is_empty() {
                    return Err("nothing is left after cutting the holes".into());
                }
                s.objects.retain(|o| !ids.contains(&o.id));
                s.next_id += 1;
                let id = s.next_id;
                s.objects.push(from_mesh(id, format!("group {id}"), color, mesh));
                json!({ "id": id })
            }
            "split" => {
                let id = id_of(args)?;
                let z = args["z"].as_f64().ok_or("'z' (cut height in mm) is required")?;
                let i = s.objects.iter().position(|o| o.id == id).ok_or("no object with that id")?;
                let source = s.objects[i].clone();
                let mesh = source.world()?;
                let (lo, hi) = mesh.bounds();
                if z <= lo[2] || z >= hi[2] {
                    return Err(format!("cut height must be between {:.2} and {:.2} mm", lo[2], hi[2]));
                }
                let half = |from: f64, to: f64| {
                    let cutter = Object {
                        size: [hi[0] - lo[0] + 2.0, hi[1] - lo[1] + 2.0, to - from],
                        position: [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, (from + to) / 2.0],
                        ..Object::default()
                    };
                    mesh.subtract(&cutter.world()?)
                };
                let lower = half(z, hi[2] + 1.0)?;
                let upper = half(lo[2] - 1.0, z)?;
                s.objects.remove(i);
                let mut ids = vec![];
                for (part, mesh) in [("bottom", lower), ("top", upper)] {
                    s.next_id += 1;
                    let id = s.next_id;
                    s.objects.push(from_mesh(id, format!("{} {part}", source.name), source.color.clone(), mesh));
                    ids.push(id);
                }
                json!({ "ids": ids })
            }
            "load" => {
                let loaded: Scene = serde_json::from_value(args["scene"].clone()).map_err(|e| e.to_string())?;
                for o in &loaded.objects {
                    o.validate()?;
                }
                s = loaded;
                s.next_id = s.objects.iter().map(|o| o.id).max().unwrap_or(0).max(s.next_id);
                json!({ "loaded": s.objects.len() })
            }
            "clear" => {
                s.objects.clear();
                json!({ "cleared": true })
            }
            "undo" => {
                let prev = self.undo.pop().ok_or("nothing to undo")?;
                self.last_step = None;
                self.redo.push(std::mem::replace(&mut self.scene, prev));
                return Ok(json!({ "undone": true }));
            }
            "redo" => {
                let next = self.redo.pop().ok_or("nothing to redo")?;
                self.last_step = None;
                self.undo.push(std::mem::replace(&mut self.scene, next));
                return Ok(json!({ "redone": true }));
            }
            _ => return Err(format!("unknown operation '{op}'")),
        };
        self.commit(s, step);
        Ok(result)
    }
}
