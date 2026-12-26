//! Model Context Protocol (JSON-RPC) so Claude can build models. Transport lives in the app.
use crate::scene::{Doc, SHAPES};
use serde_json::{json, Value};

fn tools() -> Value {
    let vec3 = json!({ "type": "array", "items": { "type": "number" }, "minItems": 3, "maxItems": 3 });
    let fields = json!({
        "shape": { "type": "string", "enum": &SHAPES[..17] },
        "name": { "type": "string" },
        "size": vec3, "position": vec3, "rotation": vec3,
        "color": { "type": "string", "description": "#rrggbb" },
        "hole": { "type": "boolean", "description": "true = cut this shape out of the solids" },
        "group": { "type": "integer", "description": "a hole with a group only cuts that group" },
        "segments": { "type": "integer" },
        "radius": { "type": "number", "description": "mm: tube wall, roundbox corner, torus thickness, gear bore diameter, thread pitch, spring wire" },
        "count": { "type": "integer", "description": "gear teeth, star points, spring turns" },
        "mirror": { "type": "array", "items": { "type": "boolean" } },
        "points": { "type": "array", "items": { "type": "array", "items": { "type": "number" } },
                    "description": "extrude: [x,y] outline; revolve: [radius,z] profile" }
    });
    let mut with_id = fields.clone();
    with_id["id"] = json!({ "type": "integer" });
    let id = json!({ "id": { "type": "integer" } });
    let tool = |name: &str, desc: &str, props: Value, req: &[&str]| {
        json!({ "name": name, "description": desc, "inputSchema": { "type": "object", "properties": props, "required": req } })
    };
    json!([
        tool("get_scene", "List all objects. Units are mm, Z is up, position is the object centre.", json!({}), &[]),
        tool("add", "Add a shape. size is [width X, depth Y, height Z] in mm. Without position it sits on the bed at the centre (0,0).", fields, &["shape"]),
        tool("update", "Change fields of an object.", with_id, &["id"]),
        tool("delete", "Delete an object.", id.clone(), &["id"]),
        tool("duplicate", "Copy an object next to itself.", id, &["id"]),
        tool("simplify", "Reduce triangles of an imported mesh.", json!({ "id": { "type": "integer" }, "keep": { "type": "number", "description": "0.01-1" } }), &["id", "keep"]),
        tool("drop", "Put objects down onto the bed.", json!({ "ids": { "type": "array", "items": { "type": "integer" } } }), &["ids"]),
        tool("align", "Align objects on one axis.", json!({ "ids": { "type": "array", "items": { "type": "integer" } }, "axis": { "type": "integer", "description": "0=X 1=Y 2=Z" }, "mode": { "type": "string", "enum": ["min", "center", "max"] } }), &["ids", "axis"]),
        tool("array", "Repeat an object in a line (step) or in a circle (center).", json!({ "id": { "type": "integer" }, "count": { "type": "integer" }, "mode": { "type": "string", "enum": ["line", "circle"] }, "step": { "type": "array", "items": { "type": "number" } }, "center": { "type": "array", "items": { "type": "number" } } }), &["id", "count"]),
        tool("arrange", "Lay all objects out on the plate without overlap.", json!({ "width": { "type": "number" } }), &[]),
        tool("merge", "Fuse objects (holes are cut) into one mesh.", json!({ "ids": { "type": "array", "items": { "type": "integer" } } }), &["ids"]),
        tool("split", "Cut an object horizontally at height z into two parts.", json!({ "id": { "type": "integer" }, "z": { "type": "number" } }), &["id", "z"]),
        tool("clear", "Remove everything (undoable).", json!({}), &[]),
        tool("undo", "Undo the last change.", json!({}), &[]),
    ])
}

/// Returns `None` for notifications. The bool says whether the scene changed.
pub fn handle(req: &Value, doc: &mut Doc) -> (Option<Value>, bool) {
    let Some(id) = req.get("id").cloned() else { return (None, false) };
    let mut changed = false;
    let result = match req["method"].as_str().unwrap_or("") {
        "initialize" => Ok(json!({
            "protocolVersion": req["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "model2print", "version": env!("CARGO_PKG_VERSION") },
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools() })),
        "tools/call" => {
            let name = req["params"]["name"].as_str().unwrap_or("");
            let args = req["params"].get("arguments").cloned().unwrap_or_else(|| json!({}));
            let out = if name == "get_scene" {
                let list: Vec<Value> = doc.scene.objects.iter().map(|o| {
                    let mut v = serde_json::to_value(o).unwrap_or_default();
                    if let Some(m) = v.as_object_mut() {
                        m.remove("mesh");
                    }
                    v
                }).collect();
                Ok(json!(list))
            } else {
                let r = doc.apply(name, &args);
                changed = r.is_ok();
                r
            };
            let (text, is_error) = match out {
                Ok(v) => (v.to_string(), false),
                Err(e) => (e, true),
            };
            Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }))
        }
        m => Err(json!({ "code": -32601, "message": format!("method '{m}' not found") })),
    };
    let body = match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e }),
    };
    (Some(body), changed)
}
