//! Triangle meshes in millimetres, Z up.
use boolmesh::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Mesh {
    pub v: Vec<[f64; 3]>,
    pub t: Vec<[u32; 3]>,
}

impl Mesh {
    pub fn is_empty(&self) -> bool {
        self.t.is_empty()
    }

    pub fn bounds(&self) -> ([f64; 3], [f64; 3]) {
        let mut lo = [f64::MAX; 3];
        let mut hi = [f64::MIN; 3];
        for p in &self.v {
            for i in 0..3 {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
        }
        if self.v.is_empty() {
            return ([0.0; 3], [0.0; 3]);
        }
        (lo, hi)
    }

    /// Signed volume in mm³ (positive when faces point outwards).
    pub fn volume(&self) -> f64 {
        self.t
            .iter()
            .map(|t| {
                let [a, b, c] = t.map(|i| self.v[i as usize]);
                (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
                    + a[2] * (b[0] * c[1] - b[1] * c[0]))
                    / 6.0
            })
            .sum()
    }

    pub fn flip(&mut self) {
        for t in &mut self.t {
            t.swap(1, 2);
        }
    }

    pub fn append(&mut self, other: &Mesh) {
        let n = self.v.len() as u32;
        self.v.extend_from_slice(&other.v);
        self.t.extend(other.t.iter().map(|t| t.map(|i| i + n)));
    }

    /// Merges identical vertices (to 1/10000 mm) and drops collapsed triangles.
    pub fn weld(&self) -> Mesh {
        let mut map = HashMap::new();
        let mut out = Mesh::default();
        let remap: Vec<u32> = self
            .v
            .iter()
            .map(|p| {
                let key = p.map(|c| (c * 1e4).round() as i64);
                *map.entry(key).or_insert_with(|| {
                    out.v.push(*p);
                    out.v.len() as u32 - 1
                })
            })
            .collect();
        for t in &self.t {
            let t = t.map(|i| remap[i as usize]);
            if t[0] != t[1] && t[1] != t[2] && t[0] != t[2] {
                out.t.push(t);
            }
        }
        out
    }

    fn manifold(&self) -> Result<boolmesh::prelude::Manifold, String> {
        let pos: Vec<f64> = self.v.iter().flatten().copied().collect();
        let idx: Vec<usize> = self.t.iter().flatten().map(|&i| i as usize).collect();
        Manifold::new(&pos, &idx)
    }

    fn boolean(&self, other: &Mesh, op: OpType) -> Result<Mesh, String> {
        let r = compute_boolean(&self.manifold()?, &other.manifold()?, op)?;
        Ok(Mesh {
            v: r.ps.iter().map(|p| [p.x as f64, p.y as f64, p.z as f64]).collect(),
            t: r.hs.chunks(3).map(|h| [h[0].tail as u32, h[1].tail as u32, h[2].tail as u32]).collect(),
        }
        .weld())
    }

    pub fn union(&self, o: &Mesh) -> Result<Mesh, String> {
        if self.is_empty() {
            return Ok(o.clone());
        }
        if o.is_empty() {
            return Ok(self.clone());
        }
        self.boolean(o, OpType::Add)
    }

    pub fn subtract(&self, o: &Mesh) -> Result<Mesh, String> {
        if self.is_empty() || o.is_empty() {
            return Ok(self.clone());
        }
        let (a, b) = (self.bounds(), o.bounds());
        if (0..3).any(|i| a.1[i] < b.0[i] || b.1[i] < a.0[i]) {
            return Ok(self.clone());
        }
        self.boolean(o, OpType::Subtract)
    }

    /// Reduces the triangle count to about `keep` (0..1) of the original.
    pub fn simplify(&self, keep: f64) -> Mesh {
        let m = self.weld();
        if m.is_empty() || keep >= 0.999 {
            return m;
        }
        let pos: Vec<f32> = m.v.iter().flatten().map(|&c| c as f32).collect();
        let bytes: Vec<u8> = pos.iter().flat_map(|f| f.to_ne_bytes()).collect();
        let adapter = meshopt::VertexDataAdapter::new(&bytes, 12, 0).expect("vertex layout");
        let idx: Vec<u32> = m.t.iter().flatten().copied().collect();
        let target = ((idx.len() as f64 * keep.max(0.01)) as usize / 3).max(4) * 3;
        let r = meshopt::simplify(&idx, &adapter, target, 1.0, meshopt::SimplifyOptions::None, None);
        Mesh { v: m.v, t: r.chunks(3).map(|c| [c[0], c[1], c[2]]).collect() }.compact()
    }

    fn compact(&self) -> Mesh {
        let mut map = vec![u32::MAX; self.v.len()];
        let mut out = Mesh::default();
        for t in &self.t {
            out.t.push(t.map(|i| {
                let i = i as usize;
                if map[i] == u32::MAX {
                    map[i] = out.v.len() as u32;
                    out.v.push(self.v[i]);
                }
                map[i]
            }));
        }
        out
    }
}

fn area2(p: &[[f64; 2]]) -> f64 {
    (0..p.len()).map(|i| { let (a, b) = (p[i], p[(i + 1) % p.len()]); a[0] * b[1] - b[0] * a[1] }).sum()
}

/// Ear clipping for a simple counter-clockwise polygon.
fn triangulate(p: &[[f64; 2]]) -> Vec<[usize; 3]> {
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let mut ids: Vec<usize> = (0..p.len()).collect();
    let mut out = vec![];
    while ids.len() > 3 {
        let n = ids.len();
        let ear = (0..n).find(|&i| {
            let (a, b, c) = (ids[(i + n - 1) % n], ids[i], ids[(i + 1) % n]);
            cross(p[a], p[b], p[c]) > 1e-12
                && !ids.iter().any(|&q| {
                    q != a && q != b && q != c
                        && cross(p[a], p[b], p[q]) >= 0.0
                        && cross(p[b], p[c], p[q]) >= 0.0
                        && cross(p[c], p[a], p[q]) >= 0.0
                })
        });
        let Some(i) = ear else { break };
        out.push([ids[(i + n - 1) % n], ids[i], ids[(i + 1) % n]]);
        ids.remove(i);
    }
    if ids.len() == 3 {
        out.push([ids[0], ids[1], ids[2]]);
    }
    out
}

/// Extrudes a polygon from z=-0.5 to 0.5. `top` scales the upper face (0 = apex).
pub fn extrude(poly: &[[f64; 2]], top: f64) -> Result<Mesh, String> {
    if poly.len() < 3 {
        return Err("a polygon needs at least 3 points".into());
    }
    let mut p = poly.to_vec();
    if area2(&p) < 0.0 {
        p.reverse();
    }
    let n = p.len();
    let tri = triangulate(&p);
    if tri.len() != n - 2 {
        return Err("polygon intersects itself".into());
    }
    let apex = top <= 1e-6;
    let mut m = Mesh::default();
    m.v.extend(p.iter().map(|q| [q[0], q[1], -0.5]));
    if apex {
        m.v.push([0.0, 0.0, 0.5]);
    } else {
        m.v.extend(p.iter().map(|q| [q[0] * top, q[1] * top, 0.5]));
    }
    for t in &tri {
        let [a, b, c] = t.map(|i| i as u32);
        m.t.push([a, c, b]);
        if !apex {
            let n = n as u32;
            m.t.push([a + n, b + n, c + n]);
        }
    }
    for i in 0..n as u32 {
        let j = (i + 1) % n as u32;
        let n = n as u32;
        if apex {
            m.t.push([i, j, n]);
        } else {
            m.t.push([i, j, j + n]);
            m.t.push([i, j + n, i + n]);
        }
    }
    Ok(m)
}

/// Spins a profile of (radius, z) points around the Z axis. The profile is closed.
pub fn revolve(profile: &[[f64; 2]], segments: usize) -> Result<Mesh, String> {
    if profile.len() < 3 {
        return Err("a profile needs at least 3 points".into());
    }
    let mut p = profile.to_vec();
    if area2(&p) < 0.0 {
        p.reverse();
    }
    let s = segments.clamp(3, 360);
    let mut m = Mesh::default();
    // A point on the axis is one shared vertex, every other point is a ring.
    let start: Vec<(u32, bool)> = p
        .iter()
        .map(|q| {
            let at = m.v.len() as u32;
            if q[0].abs() < 1e-9 {
                m.v.push([0.0, 0.0, q[1]]);
                (at, true)
            } else {
                for k in 0..s {
                    let a = TAU * k as f64 / s as f64;
                    m.v.push([q[0] * a.cos(), q[0] * a.sin(), q[1]]);
                }
                (at, false)
            }
        })
        .collect();
    let id = |i: usize, k: usize| if start[i].1 { start[i].0 } else { start[i].0 + (k % s) as u32 };
    for i in 0..p.len() {
        let j = (i + 1) % p.len();
        for k in 0..s {
            if !start[j].1 {
                m.t.push([id(i, k), id(j, k + 1), id(j, k)]);
            }
            if !start[i].1 {
                m.t.push([id(i, k), id(i, k + 1), id(j, k + 1)]);
            }
        }
    }
    if m.volume() < 0.0 {
        m.flip();
    }
    Ok(m)
}

pub fn ngon(n: usize) -> Vec<[f64; 2]> {
    let n = n.clamp(3, 360);
    (0..n)
        .map(|i| {
            let a = TAU * i as f64 / n as f64 + PI / n as f64;
            [0.5 * a.cos(), 0.5 * a.sin()]
        })
        .collect()
}

/// A screw thread with a 60° style profile. Use it as a hole for an internal thread.
pub fn thread(diameter: f64, height: f64, pitch: f64, segments: usize) -> Mesh {
    let s = segments.clamp(16, 180);
    let pitch = pitch.clamp(0.2, height.max(0.2));
    let rings = ((height / pitch * 12.0).ceil() as usize).clamp(4, 4000);
    let depth = (0.54 * pitch).min(diameter * 0.2);
    let mut m = Mesh::default();
    for j in 0..=rings {
        let z = height * j as f64 / rings as f64;
        for k in 0..s {
            let phase = (z / pitch - k as f64 / s as f64).rem_euclid(1.0);
            let tooth = (((0.5 - (phase - 0.5).abs()) * 2.0 - 0.5) * 1.4 + 0.5).clamp(0.0, 1.0);
            let r = diameter / 2.0 - depth * (1.0 - tooth);
            let a = TAU * k as f64 / s as f64;
            m.v.push([r * a.cos(), r * a.sin(), z - height / 2.0]);
        }
    }
    let id = |j: usize, k: usize| (j * s + k % s) as u32;
    let bottom = m.v.len() as u32;
    m.v.push([0.0, 0.0, -height / 2.0]);
    m.v.push([0.0, 0.0, height / 2.0]);
    for k in 0..s {
        for j in 0..rings {
            m.t.push([id(j, k), id(j, k + 1), id(j + 1, k + 1)]);
            m.t.push([id(j, k), id(j + 1, k + 1), id(j + 1, k)]);
        }
        m.t.push([bottom, id(0, k + 1), id(0, k)]);
        m.t.push([bottom + 1, id(rings, k), id(rings, k + 1)]);
    }
    m
}

/// A helical spring: a round wire swept along a helix, closed at both ends.
pub fn spring(diameter: f64, height: f64, wire: f64, turns: usize, segments: usize) -> Mesh {
    let turns = turns.clamp(1, 100);
    let wire = wire.clamp(0.2, diameter / 3.0);
    let per_turn = segments.clamp(12, 96);
    let steps = turns * per_turn;
    let ring = 16usize;
    let big = (diameter - wire) / 2.0;
    let rise = (height - wire).max(0.1);
    let mut m = Mesh::default();
    for i in 0..=steps {
        let a = TAU * i as f64 / per_turn as f64;
        let z = rise * i as f64 / steps as f64 - rise / 2.0;
        for k in 0..ring {
            let b = TAU * k as f64 / ring as f64;
            let r = big + wire / 2.0 * b.cos();
            m.v.push([r * a.cos(), r * a.sin(), z + wire / 2.0 * b.sin()]);
        }
    }
    let id = |i: usize, k: usize| (i * ring + k % ring) as u32;
    for i in 0..steps {
        for k in 0..ring {
            m.t.push([id(i, k), id(i + 1, k), id(i + 1, k + 1)]);
            m.t.push([id(i, k), id(i + 1, k + 1), id(i, k + 1)]);
        }
    }
    for k in 1..ring - 1 {
        m.t.push([id(0, 0), id(0, k), id(0, k + 1)]);
        m.t.push([id(steps, 0), id(steps, k + 1), id(steps, k)]);
    }
    if m.volume() < 0.0 {
        m.flip();
    }
    m
}

pub fn gear_outline(teeth: usize) -> Vec<[f64; 2]> {
    let n = teeth.clamp(6, 120);
    let tip = 1.0;
    // Tooth depth follows the module: 2.25 m on a tip diameter of (n + 2) m.
    let root = 1.0 - 4.5 / (n as f64 + 2.0);
    let mut p = vec![];
    for i in 0..n {
        for (f, r) in [(0.0, root), (0.18, root), (0.32, tip), (0.55, tip), (0.69, root)] {
            let a = TAU * (i as f64 + f) / n as f64;
            p.push([r * a.cos(), r * a.sin()]);
        }
    }
    p
}

pub fn star_outline(points: usize) -> Vec<[f64; 2]> {
    let n = points.clamp(3, 60);
    (0..n * 2)
        .map(|i| {
            let a = TAU * i as f64 / (n * 2) as f64 + PI / 2.0;
            let r = if i % 2 == 0 { 1.0 } else { 0.45 };
            [r * a.cos(), r * a.sin()]
        })
        .collect()
}

pub fn heart_outline(segments: usize) -> Vec<[f64; 2]> {
    let n = segments.clamp(24, 200);
    (0..n)
        .map(|i| {
            let t = TAU * i as f64 / n as f64;
            [16.0 * t.sin().powi(3), 13.0 * t.cos() - 5.0 * (2.0 * t).cos() - 2.0 * (3.0 * t).cos() - (4.0 * t).cos()]
        })
        .collect()
}

/// Convex prism with every edge rounded (or chamfered).
///
/// `outline` is counter-clockwise in mm, `corner` rounds the upright edges and `edge` the top and
/// bottom ones. All rings have the same number of points, so they can simply be stitched together.
pub fn rounded_prism(outline: &[[f64; 2]], height: f64, corner: f64, edge: f64, chamfer: bool) -> Result<Mesh, String> {
    let n = outline.len();
    if n < 3 {
        return Err("outline needs at least three points".into());
    }
    let direction = |a: [f64; 2], b: [f64; 2]| {
        let (x, y) = (b[0] - a[0], b[1] - a[1]);
        let l = x.hypot(y).max(1e-12);
        [x / l, y / l]
    };
    // Outward normal and turning angle at every corner.
    let edges: Vec<[f64; 2]> = (0..n).map(|i| direction(outline[i], outline[(i + 1) % n])).collect();
    let normals: Vec<f64> = edges.iter().map(|d| (-d[0]).atan2(d[1])).collect();
    let turns: Vec<f64> = (0..n)
        .map(|i| (normals[i] - normals[(i + n - 1) % n]).rem_euclid(std::f64::consts::TAU))
        .collect();
    // Limit the radius so neighbouring corners never cross.
    let mut limit = f64::MAX;
    for i in 0..n {
        let j = (i + 1) % n;
        let length = (outline[j][0] - outline[i][0]).hypot(outline[j][1] - outline[i][1]);
        let need = (turns[i] / 2.0).tan() + (turns[j] / 2.0).tan();
        if need > 1e-9 {
            limit = limit.min(length / need);
        }
    }
    let corner = corner.min(limit * 0.999).max(0.01);
    let edge = edge.min(corner).min(height / 2.0 - 0.01).max(0.01);

    let mut arcs = vec![]; // (centre, start angle, sweep, steps)
    for i in 0..n {
        let previous = edges[(i + n - 1) % n];
        let t = corner * (turns[i] / 2.0).tan();
        let start = normals[(i + n - 1) % n];
        let p = [outline[i][0] - previous[0] * t, outline[i][1] - previous[1] * t];
        let centre = [p[0] - start.cos() * corner, p[1] - start.sin() * corner];
        let steps = if chamfer { 1 } else { (turns[i].to_degrees() / 7.5).ceil().max(1.0) as usize };
        arcs.push((centre, start, turns[i], steps));
    }
    let ring = |inset: f64, z: f64| {
        let r = (corner - inset).max(0.002);
        let mut points = vec![];
        for &(c, start, sweep, steps) in &arcs {
            for k in 0..=steps {
                let a = start + sweep * k as f64 / steps as f64;
                points.push([c[0] + r * a.cos(), c[1] + r * a.sin(), z]);
            }
        }
        points
    };
    let steps = if chamfer { 1 } else { 8 };
    let mut levels = vec![]; // (inset, z), bottom to top
    for k in (0..=steps).rev() {
        let a = std::f64::consts::FRAC_PI_2 * k as f64 / steps as f64;
        let (inset, drop) = if chamfer { (edge * k as f64, edge * k as f64) } else { (edge * (1.0 - a.cos()), edge * a.sin()) };
        levels.push((inset, -height / 2.0 + edge - drop));
    }
    for i in (0..levels.len()).rev() {
        let (inset, z) = levels[i];
        levels.push((inset, -z));
    }

    let mut m = Mesh::default();
    let mut size = 0;
    for &(inset, z) in &levels {
        let points = ring(inset, z);
        size = points.len() as u32;
        m.v.extend(points);
    }
    for level in 0..levels.len() as u32 - 1 {
        for i in 0..size {
            let j = (i + 1) % size;
            let (a, b) = (level * size + i, level * size + j);
            m.t.push([a, b, b + size]);
            m.t.push([a, b + size, a + size]);
        }
    }
    let top = (levels.len() as u32 - 1) * size;
    for i in 1..size - 1 {
        m.t.push([0, i + 1, i]);
        m.t.push([top, top + i, top + i + 1]);
    }
    Ok(m.weld())
}
