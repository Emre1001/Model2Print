//! FDM slicer: walls, solid top/bottom, several infill patterns, normal and tree supports, brim,
//! plus a material and time breakdown.
use crate::mesh::Mesh;
use clipper2_rust::core::{FillRule, Path64, Paths64, Point64};
use clipper2_rust::{difference_64, inflate_paths_64, intersect_64, union_subjects_64, EndType, JoinType};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write;

const UNIT: f64 = 1000.0;
/// PLA.
const DENSITY: f64 = 1.24;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub bed: [f64; 3],
    pub layer: f64,
    pub line: f64,
    pub walls: usize,
    pub top: usize,
    pub bottom: usize,
    pub infill: f64,
    /// grid, lines, triangles, honeycomb, gyroid, concentric
    pub pattern: String,
    /// none, normal, tree
    pub support: String,
    /// Overhangs flatter than this angle from vertical get support.
    pub support_angle: f64,
    pub support_density: f64,
    pub brim: f64,
    pub nozzle_temp: u32,
    pub bed_temp: u32,
    pub speed: f64,
    pub quiet: bool,
    /// Plastic flushed per colour change in mm³.
    pub flush: f64,
    pub flush_into_infill: bool,
    pub flush_into_object: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            bed: [220.0, 220.0, 250.0],
            layer: 0.2,
            line: 0.42,
            walls: 3,
            top: 5,
            bottom: 4,
            infill: 0.15,
            pattern: "grid".into(),
            support: "none".into(),
            support_angle: 45.0,
            support_density: 0.15,
            brim: 0.0,
            nozzle_temp: 210,
            bed_temp: 60,
            speed: 80.0,
            quiet: false,
            flush: 140.0,
            flush_into_infill: false,
            flush_into_object: false,
        }
    }
}

#[derive(Serialize, Clone, Copy, Default)]
pub struct Use {
    pub grams: f64,
    pub metres: f64,
    pub minutes: f64,
}

#[derive(Serialize)]
pub struct Colour {
    pub color: String,
    pub grams: f64,
}

#[derive(Serialize, Default)]
pub struct Material {
    /// The part itself (walls, skin, infill).
    pub part: Use,
    pub support: Use,
    /// Skirt or brim.
    pub adhesion: Use,
    /// Flushed on colour changes and thrown away. An estimate.
    pub purge: Use,
    pub total: Use,
    pub changes: usize,
    /// Flush that ends up inside the part or a second object instead of the waste chute.
    pub recycled_grams: f64,
    pub colors: Vec<Colour>,
}

#[derive(Serialize)]
pub struct Sliced {
    pub gcode: String,
    /// Per layer: (kind, colour, polyline in mm). Kinds: 0 wall, 1 skin, 2 infill, 3 support, 4 brim.
    /// `colour` is an index into `material.colors`.
    pub layers: Vec<Vec<(u8, u8, Vec<[f32; 2]>)>>,
    pub minutes: f64,
    pub material: Material,
    pub layer: f64,
}

type Line = Vec<[f64; 2]>;

fn section(m: &Mesh, z: f64, off: [f64; 2]) -> Paths64 {
    let mut next: HashMap<(u32, u32), Vec<(u32, u32)>> = HashMap::new();
    let mut point: HashMap<(u32, u32), Point64> = HashMap::new();
    for t in &m.t {
        let p = t.map(|i| m.v[i as usize]);
        let above = p.map(|q| q[2] > z);
        if above[0] == above[1] && above[1] == above[2] {
            continue;
        }
        let (mut from, mut to) = (None, None);
        for k in 0..3 {
            let (i, j) = (k, (k + 1) % 3);
            if above[i] == above[j] {
                continue;
            }
            // Keyed by the sorted edge so neighbouring triangles get the identical point.
            let (a, b) = (t[i].min(t[j]), t[i].max(t[j]));
            let (pa, pb) = (m.v[a as usize], m.v[b as usize]);
            let f = (z - pa[2]) / (pb[2] - pa[2]);
            point.entry((a, b)).or_insert_with(|| {
                Point64::new(
                    ((pa[0] + (pb[0] - pa[0]) * f + off[0]) * UNIT).round() as i64,
                    ((pa[1] + (pb[1] - pa[1]) * f + off[1]) * UNIT).round() as i64,
                )
            });
            if above[i] {
                from = Some((a, b));
            } else {
                to = Some((a, b));
            }
        }
        if let (Some(f), Some(t)) = (from, to) {
            next.entry(f).or_default().push(t);
        }
    }
    let mut loops = Paths64::new();
    let mut keys: Vec<_> = next.keys().copied().collect();
    keys.sort_unstable();
    for start in keys {
        let mut at = start;
        let mut path = Path64::new();
        while let Some(n) = next.get_mut(&at).and_then(Vec::pop) {
            path.push(point[&at]);
            at = n;
        }
        if path.len() > 2 && at == start {
            loops.push(path);
        }
    }
    union_subjects_64(&loops, FillRule::NonZero)
}

fn offset(p: &Paths64, mm: f64) -> Paths64 {
    inflate_paths_64(p, mm * UNIT, JoinType::Miter, EndType::Polygon, 2.0, 0.0)
}

fn union(mut a: Paths64, b: &Paths64) -> Paths64 {
    a.extend(b.iter().cloned());
    union_subjects_64(&a, FillRule::NonZero)
}

fn mm(p: &Point64) -> [f64; 2] {
    [p.x as f64 / UNIT, p.y as f64 / UNIT]
}

fn area_mm2(p: &Paths64) -> f64 {
    p.iter()
        .map(|p| (0..p.len()).map(|i| { let (a, b) = (mm(&p[i]), mm(&p[(i + 1) % p.len()])); a[0] * b[1] - b[0] * a[1] }).sum::<f64>() / 2.0)
        .sum::<f64>()
        .abs()
}

fn closed(p: &Path64) -> Line {
    let mut l: Line = p.iter().map(mm).collect();
    l.push(l[0]);
    l
}

fn edges(area: &Paths64) -> Vec<([f64; 2], [f64; 2])> {
    area.iter().flat_map(|p| (0..p.len()).map(move |i| (mm(&p[i]), mm(&p[(i + 1) % p.len()])))).collect()
}

fn inside(edges: &[([f64; 2], [f64; 2])], q: [f64; 2]) -> bool {
    edges.iter().fold(false, |odd, (a, b)| {
        odd ^ ((a[1] > q[1]) != (b[1] > q[1]) && q[0] < a[0] + (q[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]))
    })
}

/// Parallel lines at `angle` filling `area`, spaced `gap` mm, in zig-zag order.
fn hatch(area: &Paths64, gap: f64, angle: f64) -> Vec<Line> {
    let (s, c) = angle.to_radians().sin_cos();
    let rot: Vec<Line> = area
        .iter()
        .map(|p| p.iter().map(|q| { let [x, y] = mm(q); [x * c + y * s, -x * s + y * c] }).collect())
        .collect();
    let ys = rot.iter().flatten().map(|p| p[1]);
    let (lo, hi) = (ys.clone().fold(f64::MAX, f64::min), ys.fold(f64::MIN, f64::max));
    let mut out = vec![];
    if lo > hi {
        return out;
    }
    let mut row = (lo / gap).floor() as i64;
    while (row as f64 + 0.5) * gap < hi {
        let y = (row as f64 + 0.5) * gap;
        let mut xs = vec![];
        for p in &rot {
            for i in 0..p.len() {
                let (a, b) = (p[i], p[(i + 1) % p.len()]);
                if (a[1] > y) != (b[1] > y) {
                    xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
                }
            }
        }
        xs.sort_by(f64::total_cmp);
        let back = |x: f64| [x * c - y * s, x * s + y * c];
        let mut segs: Vec<Line> = xs.chunks_exact(2).filter(|w| w[1] - w[0] > 0.3).map(|w| vec![back(w[0]), back(w[1])]).collect();
        if row % 2 != 0 {
            segs.reverse();
            segs.iter_mut().for_each(|s| s.reverse());
        }
        out.extend(segs);
        row += 1;
    }
    out
}

/// Cuts open polylines down to the parts inside `area`.
fn clip(lines: Vec<Line>, area: &Paths64) -> Vec<Line> {
    let border = edges(area);
    let mut out: Vec<Line> = vec![];
    for line in lines {
        let mut run: Line = vec![];
        for w in line.windows(2) {
            let (a, b) = (w[0], w[1]);
            let d = [b[0] - a[0], b[1] - a[1]];
            let mut cuts = vec![0.0, 1.0];
            for (p, q) in &border {
                let e = [q[0] - p[0], q[1] - p[1]];
                let den = d[0] * e[1] - d[1] * e[0];
                if den.abs() > 1e-12 {
                    let t = ((p[0] - a[0]) * e[1] - (p[1] - a[1]) * e[0]) / den;
                    let u = ((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]) / den;
                    if t > 0.0 && t < 1.0 && (0.0..=1.0).contains(&u) {
                        cuts.push(t);
                    }
                }
            }
            cuts.sort_by(f64::total_cmp);
            let at = |t: f64| [a[0] + d[0] * t, a[1] + d[1] * t];
            for c in cuts.windows(2) {
                if c[1] - c[0] > 1e-9 && inside(&border, at((c[0] + c[1]) / 2.0)) {
                    let from = at(c[0]);
                    if run.last().map(|l| (l[0] - from[0]).hypot(l[1] - from[1]) > 1e-6).unwrap_or(true) {
                        if run.len() > 1 {
                            out.push(std::mem::take(&mut run));
                        }
                        run = vec![from];
                    }
                    run.push(at(c[1]));
                }
            }
        }
        if run.len() > 1 {
            out.push(run);
        }
    }
    out
}

fn extent(area: &Paths64) -> Option<([f64; 2], [f64; 2])> {
    let mut pts = area.iter().flatten().map(mm);
    let first = pts.next()?;
    Some(pts.fold((first, first), |(l, h), p| ([l[0].min(p[0]), l[1].min(p[1])], [h[0].max(p[0]), h[1].max(p[1])])))
}

fn honeycomb(area: &Paths64, side: f64) -> Vec<Line> {
    let Some((lo, hi)) = extent(area) else { return vec![] };
    let h = side * 3f64.sqrt() / 2.0;
    let mut lines = vec![];
    let mut row = (lo[1] / h).floor() as i64 - 1;
    while (row as f64) * h <= hi[1] + h {
        let base = row as f64 * h;
        let flip = if row.rem_euclid(2) == 0 { 1.0 } else { -1.0 };
        let y = if flip > 0.0 { base } else { base + h };
        let mut x = (lo[0] / (3.0 * side)).floor() * 3.0 * side - 3.0 * side;
        let mut line = vec![];
        while x <= hi[0] + 3.0 * side {
            line.extend([[x, y], [x + side, y], [x + 1.5 * side, y + flip * h], [x + 2.5 * side, y + flip * h]]);
            x += 3.0 * side;
        }
        lines.push(line);
        row += 1;
    }
    clip(lines, area)
}

/// Contours of the gyroid surface at height z (marching squares).
fn gyroid(area: &Paths64, period: f64, z: f64) -> Vec<Line> {
    let Some((lo, hi)) = extent(area) else { return vec![] };
    let k = TAU / period;
    let cell = (period / 16.0).max(0.25);
    let (nx, ny) = (((hi[0] - lo[0]) / cell) as usize + 2, ((hi[1] - lo[1]) / cell) as usize + 2);
    if nx.saturating_mul(ny) > 2_000_000 {
        return vec![];
    }
    let value = |i: usize, j: usize| {
        let (x, y) = (k * (lo[0] + i as f64 * cell), k * (lo[1] + j as f64 * cell));
        x.sin() * y.cos() + y.sin() * (k * z).cos() + (k * z).sin() * x.cos() + 1e-9
    };
    // Grid edges as keys so neighbouring cells connect exactly.
    let mut points: HashMap<(usize, usize, u8), [f64; 2]> = HashMap::new();
    let mut links: HashMap<(usize, usize, u8), Vec<(usize, usize, u8)>> = HashMap::new();
    for j in 0..ny {
        for i in 0..nx {
            let corner = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)];
            let v = corner.map(|(a, b)| value(a, b));
            let keys = [(i, j, 0u8), (i + 1, j, 1), (i, j + 1, 0), (i, j, 1)];
            let mut hit = vec![];
            for e in 0..4 {
                let (a, b) = (v[e], v[(e + 1) % 4]);
                if (a > 0.0) != (b > 0.0) {
                    let (p, q, t) = (corner[e], corner[(e + 1) % 4], a / (a - b));
                    let pos = |c: usize, d: usize| c as f64 + (d as f64 - c as f64) * t;
                    points.insert(keys[e], [lo[0] + pos(p.0, q.0) * cell, lo[1] + pos(p.1, q.1) * cell]);
                    hit.push(keys[e]);
                }
            }
            for pair in hit.chunks_exact(2) {
                links.entry(pair[0]).or_default().push(pair[1]);
                links.entry(pair[1]).or_default().push(pair[0]);
            }
        }
    }
    let mut keys: Vec<_> = links.keys().copied().collect();
    // Open ends first, then closed rings.
    keys.sort_by_key(|k| (links[k].len() != 1, *k));
    let mut lines = vec![];
    for start in keys {
        let mut at = start;
        let mut line = vec![points[&at]];
        while let Some(next) = links.get_mut(&at).and_then(Vec::pop) {
            if let Some(back) = links.get_mut(&next) {
                if let Some(i) = back.iter().position(|&x| x == at) {
                    back.swap_remove(i);
                }
            }
            at = next;
            line.push(points[&at]);
        }
        if line.len() > 1 {
            lines.push(line);
        }
    }
    clip(lines, area)
}

fn infill(area: &Paths64, pattern: &str, density: f64, gap: f64, layer: usize, z: f64) -> Vec<Line> {
    let d = density.clamp(0.0, 1.0);
    if d < 0.005 || area.is_empty() {
        return vec![];
    }
    let alt = if layer % 2 == 0 { 45.0 } else { 135.0 };
    // At full density every pattern is just solid lines.
    if d > 0.95 {
        return hatch(area, gap, alt);
    }
    match pattern {
        "lines" => hatch(area, gap / d, alt),
        "triangles" => [0.0, 60.0, 120.0].iter().flat_map(|a| hatch(area, 3.0 * gap / d, *a)).collect(),
        "honeycomb" => honeycomb(area, 1.54 * gap / d),
        "gyroid" => gyroid(area, 2.45 * gap / d, z),
        "concentric" => {
            let mut out = vec![];
            let mut ring = offset(area, -gap / 2.0);
            while !ring.is_empty() && out.len() < 2000 {
                out.extend(ring.iter().map(closed));
                ring = offset(&ring, -gap / d);
            }
            out
        }
        _ => [45.0, 135.0].iter().flat_map(|a| hatch(area, 2.0 * gap / d, *a)).collect(),
    }
}

/// Per layer: the area that hangs in the air compared to the layer below.
fn overhangs(areas: &[Paths64], reach: f64) -> Vec<Paths64> {
    (0..areas.len())
        .map(|i| if i == 0 { Paths64::new() } else { difference_64(&areas[i], &offset(&areas[i - 1], reach), FillRule::NonZero) })
        .map(|o| offset(&offset(&o, -0.05), 0.05))
        .collect()
}

/// Straight columns under every overhang, one layer of air below the part.
fn normal_support(areas: &[Paths64], over: &[Paths64]) -> Vec<Paths64> {
    let n = areas.len();
    let mut out = vec![Paths64::new(); n];
    let mut need = Paths64::new();
    for i in (0..n.saturating_sub(2)).rev() {
        if !over[i + 2].is_empty() {
            need = union(need, &offset(&over[i + 2], 0.8));
        }
        if !need.is_empty() {
            need = difference_64(&need, &offset(&areas[i], 0.6), FillRule::NonZero);
            out[i] = need.clone();
        }
    }
    out
}

struct Branch {
    p: [f64; 2],
    length: f64,
    /// How many tips have joined into this branch.
    tips: f64,
}

/// Widest stretch a layer may bridge between two support tips.
const TIP_SPACING: f64 = 5.0;

/// Contact points under an overhang: along its outline, then a coarse grid inside.
fn tip_points(area: &Paths64) -> Vec<[f64; 2]> {
    let mut out = vec![];
    for path in area {
        let mut walked = TIP_SPACING;
        for i in 0..path.len() {
            let (a, b) = (mm(&path[i]), mm(&path[(i + 1) % path.len()]));
            let len = (b[0] - a[0]).hypot(b[1] - a[1]);
            while walked <= len {
                let t = walked / len.max(1e-9);
                out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                walked += TIP_SPACING;
            }
            walked -= len;
        }
        // Even a tiny island gets one tip.
        if let Some(first) = path.first() {
            out.push(mm(first));
        }
    }
    let border = edges(area);
    if let Some((lo, hi)) = extent(area) {
        let mut y = (lo[1] / TIP_SPACING).ceil() * TIP_SPACING;
        while y <= hi[1] {
            let mut x = (lo[0] / TIP_SPACING).ceil() * TIP_SPACING;
            while x <= hi[0] {
                if inside(&border, [x, y]) {
                    out.push([x, y]);
                }
                x += TIP_SPACING;
            }
            y += TIP_SPACING;
        }
    }
    out
}

fn circle(p: [f64; 2], r: f64) -> Path64 {
    (0..16)
        .map(|i| {
            let a = TAU * i as f64 / 16.0;
            Point64::new(((p[0] + r * a.cos()) * UNIT) as i64, ((p[1] + r * a.sin()) * UNIT) as i64)
        })
        .collect()
}

/// Tree support: tips under the overhangs that walk down, merge with neighbours and thicken.
fn tree_support(areas: &[Paths64], over: &[Paths64], layer: f64) -> Vec<Paths64> {
    let n = areas.len();
    let mut out = vec![Paths64::new(); n];
    let mut branches: Vec<Branch> = vec![];
    let step = layer; // 45 degrees
    for i in (0..n.saturating_sub(2)).rev() {
        // New tips under this overhang, only where no branch is close already.
        if !over[i + 2].is_empty() {
            for p in tip_points(&over[i + 2]) {
                if branches.len() < 1500 && branches.iter().all(|b| (b.p[0] - p[0]).hypot(b.p[1] - p[1]) > TIP_SPACING * 0.8) {
                    branches.push(Branch { p, length: 0.0, tips: 1.0 });
                }
            }
        }
        if branches.is_empty() {
            continue;
        }
        let radius = |b: &Branch| (0.55 + b.length * 0.012 + (b.tips - 1.0).sqrt() * 0.22).min(2.4);
        // Walk towards the closest neighbour so trunks join.
        let goals: Vec<Option<[f64; 2]>> = branches
            .iter()
            .enumerate()
            .map(|(k, a)| {
                branches
                    .iter()
                    .enumerate()
                    .filter(|(j, _)| *j != k)
                    .map(|(_, b)| ((a.p[0] - b.p[0]).hypot(a.p[1] - b.p[1]), b.p))
                    .filter(|(d, _)| *d < 40.0)
                    .min_by(|x, y| x.0.total_cmp(&y.0))
                    .map(|x| x.1)
            })
            .collect();
        let blocked = offset(&areas[i], 0.8);
        let border = edges(&blocked);
        for (b, goal) in branches.iter_mut().zip(goals) {
            if let Some(g) = goal {
                let (dx, dy) = (g[0] - b.p[0], g[1] - b.p[1]);
                let d = dx.hypot(dy);
                if d > 1e-6 {
                    let m = step.min(d / 2.0);
                    b.p = [b.p[0] + dx / d * m, b.p[1] + dy / d * m];
                }
            }
            // Slide around the model instead of running into it.
            if inside(&border, b.p) {
                let nearest = border
                    .iter()
                    .map(|(a, c)| {
                        let e = [c[0] - a[0], c[1] - a[1]];
                        let t = (((b.p[0] - a[0]) * e[0] + (b.p[1] - a[1]) * e[1]) / (e[0] * e[0] + e[1] * e[1]).max(1e-12)).clamp(0.0, 1.0);
                        [a[0] + e[0] * t, a[1] + e[1] * t]
                    })
                    .min_by(|x, y| (x[0] - b.p[0]).hypot(x[1] - b.p[1]).total_cmp(&(y[0] - b.p[0]).hypot(y[1] - b.p[1])));
                if let Some(q) = nearest {
                    let (dx, dy) = (q[0] - b.p[0], q[1] - b.p[1]);
                    let d = dx.hypot(dy);
                    let m = (step * 3.0).min(d + 0.05) / d.max(1e-6);
                    b.p = [b.p[0] + dx * m, b.p[1] + dy * m];
                }
            }
            b.length += layer;
        }
        // Merge branches that touch.
        let mut kept: Vec<Branch> = vec![];
        for b in branches.drain(..) {
            match kept.iter_mut().find(|k| (k.p[0] - b.p[0]).hypot(k.p[1] - b.p[1]) < 1.6) {
                Some(k) => {
                    k.length = k.length.max(b.length);
                    k.tips += b.tips;
                }
                None => kept.push(b),
            }
        }
        branches = kept;
        let discs: Paths64 = branches.iter().map(|b| circle(b.p, radius(b))).collect();
        out[i] = difference_64(&union_subjects_64(&discs, FillRule::NonZero), &offset(&areas[i], 0.4), FillRule::NonZero);
    }
    out
}

type Edges = Vec<([f64; 2], [f64; 2])>;

/// Cuts a path where the filament changes, so every piece has one colour.
fn by_colour(line: &[[f64; 2]], regions: &[Edges]) -> Vec<(u8, Line)> {
    let mut out: Vec<(u8, Line)> = vec![];
    let mut current = 0;
    for w in line.windows(2) {
        let middle = [(w[0][0] + w[1][0]) / 2.0, (w[0][1] + w[1][1]) / 2.0];
        current = regions.iter().position(|r| inside(r, middle)).unwrap_or(current);
        match out.last_mut() {
            Some((c, piece)) if *c == current as u8 => piece.push(w[1]),
            _ => out.push((current as u8, vec![w[0], w[1]])),
        }
    }
    out
}

struct Writer {
    g: String,
    at: [f64; 2],
    e_per_mm: f64,
    /// seconds and filament millimetres per bucket: part, support, adhesion
    used: [(f64, f64); 3],
}

impl Writer {
    fn path(&mut self, p: &[[f64; 2]], speed: f64, bucket: usize) {
        let d = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
        let travel = d(self.at, p[0]);
        if travel > 0.05 {
            let retract = travel > 1.5;
            if retract {
                self.g.push_str("G1 E-0.8 F2100\n");
            }
            let _ = writeln!(self.g, "G0 X{:.3} Y{:.3} F9000", p[0][0], p[0][1]);
            if retract {
                self.g.push_str("G1 E0.8 F2100\n");
            }
            self.used[bucket].0 += travel / 150.0 + if retract { 0.05 } else { 0.0 };
        }
        let mut last = p[0];
        for (i, &q) in p.iter().enumerate().skip(1) {
            let len = d(last, q);
            let e = len * self.e_per_mm;
            let feed = if i == 1 { format!(" F{:.0}", speed * 60.0) } else { String::new() };
            let _ = writeln!(self.g, "G1 X{:.3} Y{:.3} E{:.5}{feed}", q[0], q[1], e);
            self.used[bucket].0 += len / speed * 1.15;
            self.used[bucket].1 += e;
            last = q;
        }
        self.at = last;
    }
}

/// Slices the merged model. `bodies` are the same solids per colour, used for the material split.
pub fn slice(mesh: &Mesh, bodies: &[(String, Mesh)], s: &Settings) -> Result<Sliced, String> {
    if mesh.is_empty() {
        return Err("nothing to slice".into());
    }
    if !(0.04..=1.2).contains(&s.layer) || !(0.1..=2.0).contains(&s.line) || s.line < s.layer || !(5.0..=600.0).contains(&s.speed) {
        return Err("layer height, line width or speed out of range".into());
    }
    if s.nozzle_temp > 320 || s.bed_temp > 130 {
        return Err("temperature out of range".into());
    }
    let (lo, hi) = mesh.bounds();
    let size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    if (0..3).any(|i| size[i] > s.bed[i]) {
        return Err(format!("model {:.1} x {:.1} x {:.1} mm does not fit the printer", size[0], size[1], size[2]));
    }
    // Centre on the bed and drop onto it.
    let off = [s.bed[0] / 2.0 - (lo[0] + hi[0]) / 2.0, s.bed[1] / 2.0 - (lo[1] + hi[1]) / 2.0];
    let count = (size[2] / s.layer).round().max(1.0) as usize;
    if count > 5000 {
        return Err("too many layers".into());
    }
    let height = |i: usize| lo[2] + (i as f64 + 0.5) * s.layer;
    let areas: Vec<Paths64> = (0..count).map(|i| section(mesh, height(i), off)).collect();

    let supports = match s.support.as_str() {
        "normal" | "tree" => {
            let reach = s.layer * s.support_angle.clamp(20.0, 80.0).to_radians().tan();
            let over = overhangs(&areas, reach);
            if s.support == "tree" { tree_support(&areas, &over, s.layer) } else { normal_support(&areas, &over) }
        }
        _ => vec![Paths64::new(); count],
    };

    let speed = if s.quiet { s.speed * 0.5 } else { s.speed };
    let filament_area = PI * 0.875 * 0.875;
    // Extrusion cross-section: rectangle with rounded ends.
    let bead = (s.line - s.layer) * s.layer + PI * (s.layer / 2.0).powi(2);
    // Neighbouring beads overlap so that the rounded edges leave no gaps.
    let gap = bead / s.layer;
    let mut w = Writer { g: String::new(), at: [0.0, 0.0], e_per_mm: bead / filament_area, used: Default::default() };
    let _ = write!(
        w.g,
        "; Model2Print\nM140 S{b}\nM104 S{n}\nG28\nM190 S{b}\nM109 S{n}\nG21\nG90\nM83\nM107\n{q}",
        b = s.bed_temp,
        n = s.nozzle_temp,
        q = if s.quiet { "M204 S500 ; quiet: low acceleration\n" } else { "" }
    );
    let mut names: Vec<String> = vec![];
    for (c, _) in bodies {
        if !names.contains(c) {
            names.push(c.clone());
        }
    }
    let mut layers = vec![];
    let mut infill_volume = vec![0.0; count];
    for i in 0..count {
        let z = (i + 1) as f64 * s.layer;
        let _ = write!(w.g, ";LAYER:{i}\nG0 Z{z:.3} F900\n");
        if i == 1 {
            w.g.push_str("M106 S255\n");
        }
        let v = if i == 0 { speed.min(30.0) } else { speed };
        let mut paths: Vec<(u8, Line, f64)> = vec![];
        if i == 0 {
            if s.brim > 0.0 {
                let rings = (s.brim.min(30.0) / gap).round() as usize;
                for k in (0..rings).rev() {
                    paths.extend(offset(&areas[0], s.line / 2.0 + k as f64 * gap).iter().map(|p| (4, closed(p), v)));
                }
            } else {
                let footprint = union(areas[0].clone(), &supports[0]);
                paths.extend(offset(&footprint, 3.0).iter().map(|p| (4, closed(p), v)));
            }
        }
        if !supports[i].is_empty() {
            paths.extend(supports[i].iter().map(|p| (3, closed(p), v * 0.8)));
            // Trees are hollow tubes, columns get a sparse fill.
            if s.support == "normal" {
                let core = offset(&supports[i], -gap);
                let density = s.support_density.clamp(0.05, 0.6);
                paths.extend(hatch(&core, gap / density, 0.0).into_iter().map(|p| (3, p, v)));
            }
        }
        for k in (0..s.walls.min(20)).rev() {
            let wall = offset(&areas[i], -(s.line / 2.0 + k as f64 * gap));
            let wall_speed = if k == 0 { v * 0.6 } else { v };
            paths.extend(wall.iter().map(|p| (0, closed(p), wall_speed)));
        }
        let inner = offset(&areas[i], -(s.walls.min(20) as f64) * gap);
        // Anything not covered by all neighbouring layers above and below must be solid.
        let mut covered = inner.clone();
        if i < s.bottom || i + s.top >= count {
            covered.clear();
        } else {
            for j in (i - s.bottom)..=(i + s.top) {
                if j != i {
                    covered = intersect_64(&covered, &areas[j], FillRule::NonZero);
                }
            }
        }
        let solid = difference_64(&inner, &covered, FillRule::NonZero);
        let angle = if i % 2 == 0 { 45.0 } else { 135.0 };
        paths.extend(hatch(&solid, gap, angle).into_iter().map(|p| (1, p, v)));
        let sparse = infill(&covered, &s.pattern, s.infill, gap, i, height(i) - lo[2]);
        infill_volume[i] = sparse.iter().map(|l| l.windows(2).map(|w| (w[0][0] - w[1][0]).hypot(w[0][1] - w[1][1])).sum::<f64>()).sum::<f64>() * bead;
        paths.extend(sparse.into_iter().map(|p| (2, p, v)));
        for (kind, p, sp) in &paths {
            let bucket = match kind { 3 => 1, 4 => 2, _ => 0 };
            w.path(p, *sp, bucket);
        }
        let regions: Vec<Edges> = if names.len() > 1 {
            names
                .iter()
                .map(|n| bodies.iter().filter(|b| &b.0 == n).flat_map(|b| edges(&section(&b.1, height(i), off))).collect())
                .collect()
        } else {
            vec![]
        };
        let small = |p: &[[f64; 2]]| p.iter().map(|q| [q[0] as f32, q[1] as f32]).collect::<Vec<_>>();
        let mut shown = vec![];
        for (kind, p, _) in &paths {
            // Support and brim come from the filament that is loaded anyway.
            if regions.is_empty() || *kind > 2 {
                shown.push((*kind, 0u8, small(p)));
            } else {
                shown.extend(by_colour(p, &regions).into_iter().map(|(c, piece)| (*kind, c, small(&piece))));
            }
        }
        layers.push(shown);
    }
    let lift = (count as f64 * s.layer + 10.0).min(s.bed[2]);
    let _ = write!(w.g, "G1 E-2 F2100\nG0 Z{lift:.2} F900\nM104 S0\nM140 S0\nM107\nM84\n");

    let used = |seconds: f64, mm: f64| Use { grams: mm * filament_area / 1000.0 * DENSITY, metres: mm / 1000.0, minutes: seconds / 60.0 };
    let [part, support, adhesion] = w.used.map(|(t, e)| used(t, e));

    // Colour changes: every extra colour in a layer needs one swap.
    let mut share = vec![0.0; names.len()];
    let (mut changes, mut purge_volume, mut recycled) = (0usize, 0.0, 0.0);
    if names.len() > 1 {
        let mut active: Option<usize> = None;
        for i in 0..count {
            let mut here = vec![0.0; names.len()];
            for (c, m) in bodies {
                let k = names.iter().position(|n| n == c).unwrap_or(0);
                here[k] += area_mm2(&section(m, height(i), off));
            }
            let mut present: Vec<usize> = (0..names.len()).filter(|&k| here[k] > 0.01).collect();
            // Start with the colour that is already loaded.
            if let Some(a) = active {
                present.sort_by_key(|&k| k != a);
            }
            let mut swaps = 0;
            for k in present {
                if active.is_some() && active != Some(k) {
                    swaps += 1;
                }
                active = Some(k);
            }
            changes += swaps;
            let mut flush = swaps as f64 * s.flush.clamp(0.0, 1000.0);
            if s.flush_into_infill {
                let take = flush.min(infill_volume[i]);
                flush -= take;
                recycled += take;
            }
            purge_volume += flush;
            for (total, a) in share.iter_mut().zip(&here) {
                *total += a;
            }
        }
        if s.flush_into_object {
            recycled += purge_volume;
            purge_volume = 0.0;
        }
    } else {
        share = vec![1.0; names.len()];
    }
    // A swap (unload, load, flush) takes roughly two minutes on a single-nozzle changer.
    let purge = Use { grams: purge_volume / 1000.0 * DENSITY, metres: purge_volume / filament_area / 1000.0, minutes: changes as f64 * 2.0 };
    let total = Use {
        grams: part.grams + support.grams + adhesion.grams + purge.grams,
        metres: part.metres + support.metres + adhesion.metres + purge.metres,
        minutes: part.minutes + support.minutes + adhesion.minutes + purge.minutes + 3.0,
    };
    let sum: f64 = share.iter().sum::<f64>().max(1e-9);
    let colors = names.into_iter().zip(share).map(|(color, a)| Colour { color, grams: part.grams * a / sum }).collect();
    Ok(Sliced {
        minutes: total.minutes,
        material: Material { part, support, adhesion, purge, total, changes, recycled_grams: recycled / 1000.0 * DENSITY, colors },
        gcode: w.g,
        layers,
        layer: s.layer,
    })
}
