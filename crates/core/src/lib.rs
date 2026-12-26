pub mod io;
pub mod mcp;
pub mod mesh;
pub mod scene;
pub mod slice;

#[cfg(test)]
mod tests {
    use super::{io, mcp, mesh::Mesh, scene::Doc, slice};
    use serde_json::json;

    fn closed(m: &Mesh) -> bool {
        let mut edges = std::collections::HashMap::new();
        for t in &m.t {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                *edges.entry((a.min(b), a.max(b))).or_insert(0i32) += if a < b { 1 } else { -1 };
            }
        }
        edges.values().all(|&v| v == 0)
    }

    #[test]
    fn every_shape_is_closed_and_faces_outwards() {
        for shape in &super::scene::SHAPES[..17] {
            let mut d = Doc::default();
            let points = if *shape == "revolve" {
                json!([[0, 0], [10, 0], [6, 20], [0, 20]])
            } else {
                json!([[0, 0], [20, 0], [20, 5], [5, 5], [5, 20], [0, 20]])
            };
            d.apply("add", &json!({ "shape": shape, "points": points })).unwrap();
            let m = d.scene.objects[0].world().unwrap();
            assert!(closed(&m), "{shape} is open");
            assert!(m.volume() > 100.0, "{shape} volume {}", m.volume());
            let (lo, _) = m.bounds();
            assert!(lo[2].abs() < 0.01, "{shape} is not on the bed");
        }
    }

    #[test]
    fn hole_cuts_the_exact_volume_and_exports_round_trip() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box", "size": [30, 30, 10] })).unwrap();
        d.apply("add", &json!({ "shape": "box", "size": [10, 10, 30], "hole": true })).unwrap();
        let m = d.scene.merged().unwrap();
        assert!(closed(&m));
        assert!((m.volume() - 8000.0).abs() < 0.1, "{}", m.volume());
        let stl = io::from_stl(&io::to_stl(&m)).unwrap();
        assert!((stl.volume() - 8000.0).abs() < 0.1);
        let three = io::from_3mf(&io::to_3mf(&d.scene.bodies().unwrap()).unwrap()).unwrap();
        assert!((three.volume() - 8000.0).abs() < 0.1);
    }

    #[test]
    fn overlapping_colours_do_not_overlap_in_bodies() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box" })).unwrap();
        d.apply("add", &json!({ "shape": "box", "position": [10, 5, 12], "color": "#ff0000" })).unwrap();
        let total: f64 = d.scene.bodies().unwrap().iter().map(|b| b.mesh.volume()).sum();
        let overlap = 10.0 * 15.0 * 18.0;
        assert!((total - (16000.0 - overlap)).abs() < 0.1, "{total}");
    }

    fn cut(d: &Doc, s: slice::Settings) -> slice::Sliced {
        let bodies: Vec<_> = d.scene.bodies().unwrap().into_iter().map(|b| (b.color, b.mesh)).collect();
        slice::slice(&d.scene.merged().unwrap(), &bodies, &s).unwrap()
    }

    #[test]
    fn slicing_a_cube_uses_a_plausible_amount_of_plastic() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box" })).unwrap();
        let r = cut(&d, slice::Settings::default());
        assert_eq!(r.layers.len(), 100);
        assert!(r.material.total.grams > 2.5 && r.material.total.grams < 6.0, "{} g", r.material.total.grams);
        assert!(r.gcode.contains("M104 S210"));
        let full = cut(&d, slice::Settings { infill: 1.0, ..Default::default() });
        assert!((full.material.part.grams - 9.92).abs() < 0.7, "{} g", full.material.part.grams);
    }

    #[test]
    fn every_infill_pattern_gives_a_similar_density() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box", "size": [60, 60, 10] })).unwrap();
        let grams = |pattern: &str, infill: f64| {
            let s = slice::Settings { pattern: pattern.into(), infill, walls: 1, top: 0, bottom: 0, ..Default::default() };
            cut(&d, s).material.part.grams
        };
        let walls = grams("lines", 0.0);
        let expected = grams("lines", 0.3) - walls;
        for p in ["grid", "triangles", "honeycomb", "gyroid", "concentric"] {
            let got = grams(p, 0.3) - walls;
            assert!(got > expected * 0.7 && got < expected * 1.35, "{p}: {got} vs {expected}");
        }
    }

    #[test]
    fn supports_appear_only_under_overhangs() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box", "size": [10, 10, 20] })).unwrap();
        let with = |d: &Doc, kind: &str| cut(d, slice::Settings { support: kind.into(), ..Default::default() }).material.support.grams;
        assert!(with(&d, "normal") < 0.01 && with(&d, "tree") < 0.01);
        d.apply("add", &json!({ "shape": "box", "size": [40, 40, 3], "position": [0, 0, 21.5] })).unwrap();
        let (normal, tree) = (with(&d, "normal"), with(&d, "tree"));
        assert!(normal > 0.5, "normal {normal}");
        assert!(tree > 0.1, "tree {tree}");
        assert!(tree < normal * 0.3, "tree {tree} should be far below normal {normal}");
    }

    #[test]
    fn colour_changes_show_up_as_purge() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box" })).unwrap();
        d.apply("add", &json!({ "shape": "box", "position": [30, 0, 10], "color": "#ff0000" })).unwrap();
        let r = cut(&d, slice::Settings::default());
        assert_eq!(r.material.changes, 100);
        assert!((r.material.purge.grams - 17.36).abs() < 0.1, "{}", r.material.purge.grams);
        let saved = cut(&d, slice::Settings { flush_into_object: true, ..Default::default() });
        assert!(saved.material.purge.grams < 0.001 && saved.material.recycled_grams > 17.0);
    }

    #[test]
    fn simplify_reduces_triangles() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "sphere", "segments": 128 })).unwrap();
        let m = d.scene.merged().unwrap();
        let s = m.simplify(0.2);
        assert!(s.t.len() < m.t.len() / 3);
        assert!((s.volume() - m.volume()).abs() / m.volume() < 0.05);
    }

    #[test]
    fn pro_operations_keep_volumes_right() {
        let mut d = Doc::default();
        d.apply("add", &json!({ "shape": "box" })).unwrap();
        d.apply("split", &json!({ "id": 1, "z": 5 })).unwrap();
        let v: Vec<f64> = d.scene.bodies().unwrap().iter().map(|b| b.mesh.volume()).collect();
        assert!((v[0] - 2000.0).abs() < 0.1 && (v[1] - 6000.0).abs() < 0.1, "{v:?}");
        d.apply("merge", &json!({ "ids": [2, 3] })).unwrap();
        assert!((d.scene.merged().unwrap().volume() - 8000.0).abs() < 0.1);
        d.apply("array", &json!({ "id": 4, "count": 3 })).unwrap();
        d.apply("arrange", &json!({})).unwrap();
        assert!((d.scene.merged().unwrap().volume() - 24000.0).abs() < 0.5);
        d.apply("add", &json!({ "shape": "box", "size": [30, 30, 10], "mirror": [true, false, false] })).unwrap();
        d.apply("add", &json!({ "shape": "thread", "size": [10, 10, 30], "hole": true, "radius": 1.5 })).unwrap();
        assert!(closed(&d.scene.merged().unwrap()));
    }

    #[test]
    fn claude_can_build_and_undo() {
        let mut d = Doc::default();
        let call = |name: &str, args| json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } });
        let (r, changed) = mcp::handle(&call("add", json!({ "shape": "cylinder" })), &mut d);
        assert!(changed && r.unwrap()["result"]["isError"] == false);
        let (r, changed) = mcp::handle(&call("add", json!({ "shape": "banana" })), &mut d);
        assert!(!changed && r.unwrap()["result"]["isError"] == true);
        mcp::handle(&call("undo", json!({})), &mut d);
        assert!(d.scene.objects.is_empty());
    }

    #[test]
    fn bores_remove_exact_volume_and_follow_the_part() {
        let mut doc = crate::scene::Doc::default();
        doc.apply("add", &serde_json::json!({ "shape": "box", "size": [20, 20, 20] })).unwrap();
        let drill = serde_json::json!({ "at": [0, 0, 0.5], "dir": [0, 0, -1], "diameter": 5, "depth": 0 });
        doc.apply("update", &serde_json::json!({ "id": 1, "drills": [drill] })).unwrap();
        let hole = std::f64::consts::PI * 2.5 * 2.5;
        let v = doc.scene.merged().unwrap().volume();
        assert!((v - (8000.0 - hole * 20.0)).abs() < 3.0, "{v}");
        // Taller part: still through, same diameter. Turned part: same volume.
        doc.apply("update", &serde_json::json!({ "id": 1, "size": [20, 20, 40], "rotation": [90, 0, 30] })).unwrap();
        let v = doc.scene.merged().unwrap().volume();
        assert!((v - (16000.0 - hole * 40.0)).abs() < 6.0, "{v}");
        assert!(doc.apply("update", &serde_json::json!({ "id": 1, "drills": [{ "diameter": 5 }] })).is_err());
    }

    #[test]
    fn rounded_edges_keep_the_outer_size() {
        for (shape, chamfer) in [("box", false), ("box", true), ("roundbox", false), ("cylinder", false), ("prism", true)] {
            let mut doc = crate::scene::Doc::default();
            doc.apply("add", &serde_json::json!({ "shape": shape, "size": [30, 20, 10], "radius": 4 })).unwrap();
            let sharp = doc.scene.merged().unwrap().volume();
            doc.apply("update", &serde_json::json!({ "id": 1, "edge": 2, "chamfer": chamfer })).unwrap();
            let m = doc.scene.merged().unwrap();
            let (lo, hi) = m.bounds();
            for (axis, size) in [30.0, 20.0, 10.0].into_iter().enumerate() {
                assert!((hi[axis] - lo[axis] - size).abs() < 0.05, "{shape}: {} != {size}", hi[axis] - lo[axis]);
            }
            assert!(m.volume() < sharp && m.volume() > sharp * 0.8, "{shape}: {} of {sharp}", m.volume());
        }
        // A radius far too large is limited instead of breaking the part.
        let mut doc = crate::scene::Doc::default();
        doc.apply("add", &serde_json::json!({ "shape": "box", "size": [10, 10, 4], "edge": 50 })).unwrap();
        assert!(doc.scene.merged().unwrap().volume() > 100.0);
    }

    #[test]
    fn every_size_is_the_outer_size_in_millimetres() {
        for shape in crate::scene::SHAPES.iter().filter(|s| !["mesh", "extrude", "revolve"].contains(*s)) {
            let mut doc = crate::scene::Doc::default();
            doc.apply("add", &serde_json::json!({ "shape": shape, "size": [30, 20, 10], "segments": if *shape == "pyramid" { 4 } else if *shape == "prism" { 6 } else { 64 } })).unwrap();
            let (lo, hi) = doc.scene.merged().unwrap().bounds();
            for (axis, size) in [30.0, 20.0, 10.0].into_iter().enumerate() {
                assert!((hi[axis] - lo[axis] - size).abs() < 0.02, "{shape} axis {axis}: {}", hi[axis] - lo[axis]);
            }
        }
    }

    #[test]
    fn one_step_is_undone_at_once() {
        let mut d = Doc::default();
        let act = |d: &mut Doc, step: Option<u64>, op: &str, args: serde_json::Value| {
            d.step = step;
            d.apply(op, &args).unwrap();
        };
        act(&mut d, Some(1), "add", json!({ "shape": "box", "size": [10, 10, 10] }));
        act(&mut d, Some(2), "add", json!({ "shape": "box", "size": [10, 10, 10] }));
        act(&mut d, Some(2), "update", json!({ "id": 2, "position": [20, 0, 5] }));
        act(&mut d, None, "add", json!({ "shape": "box", "size": [5, 5, 5] }));
        act(&mut d, None, "add", json!({ "shape": "box", "size": [5, 5, 5] }));
        let mut counts = vec![];
        for _ in 0..4 {
            act(&mut d, None, "undo", json!({}));
            counts.push(d.scene.objects.len());
        }
        assert_eq!(counts, [3, 2, 1, 0]);
        act(&mut d, None, "redo", json!({}));
        act(&mut d, None, "redo", json!({}));
        assert_eq!(d.scene.objects.len(), 2);
        assert_eq!(d.scene.objects[1].position[0], 20.0);
    }
}
