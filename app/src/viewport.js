// 3D view. Z is up, units are millimetres.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

import { createDimensions } from './dimensions.js';

const ease = k => 1 - (1 - k) ** 3;
const back = k => 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2;
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const reduce = { get matches() { return motionQuery.matches || document.documentElement.classList.contains('calm'); } };
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function createViewport(el, { onSelect, onTransform, onMeasure, onDimension, dimensionNames, onFace }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = true;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 8000);
  camera.up.set(0, 0, 1);
  camera.position.set(210, -260, 210);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.enableZoom = false; // own wheel handling for mouse and touchpad
  orbit.target.set(0, 0, 15);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x445058, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.position.set(140, -100, 320);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -220, right: 220, top: 220, bottom: -220, far: 900 });
  sun.shadow.radius = 4;
  scene.add(sun);

  const plate = new THREE.Group();
  scene.add(plate);
  let bed = [220, 220, 250];
  function buildPlate() {
    plate.children.forEach(c => c.geometry.dispose());
    plate.clear();
    const [w, d] = bed;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color: css('--plate'), roughness: 0.95 }));
    floor.receiveShadow = true;
    floor.position.z = -0.06;
    const pts = { minor: [], major: [] };
    for (let x = -w / 2; x <= w / 2 + 0.01; x += 10) pts[Math.round(x) % 50 ? 'minor' : 'major'].push(x, -d / 2, 0, x, d / 2, 0);
    for (let y = -d / 2; y <= d / 2 + 0.01; y += 10) pts[Math.round(y) % 50 ? 'minor' : 'major'].push(-w / 2, y, 0, w / 2, y, 0);
    plate.add(floor);
    for (const [key, opacity] of [['minor', 0.1], ['major', 0.24]]) {
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts[key], 3));
      plate.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: css('--grid'), transparent: true, opacity })));
    }
  }
  function theme() {
    scene.background = new THREE.Color(css('--stage'));
    buildPlate();
  }

  const clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e5);
  const objects = new Map();
  const geometries = new Map();
  let selected = [];
  let showOverhang = false;
  let wire = false;
  const tweens = new Set();
  const tween = (duration, step, curve = ease) => {
    const t = { start: performance.now(), duration: reduce.matches ? 1 : duration, step, curve };
    tweens.add(t);
    return t;
  };

  function geometry(data) {
    let g = geometries.get(data.key);
    if (g) return g;
    const indexed = new THREE.BufferGeometry();
    indexed.setAttribute('position', new THREE.Float32BufferAttribute(data.vertices, 3));
    indexed.setIndex(data.triangles);
    g = indexed.toNonIndexed(); // flat, crisp faces
    g.computeVertexNormals();
    indexed.dispose();
    geometries.set(data.key, g);
    return g;
  }

  function material(o) {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.04, clippingPlanes: [clip], side: THREE.DoubleSide });
    paint(m, o);
    return m;
  }
  function paint(m, o) {
    m.color.set(o.hole ? '#8b98a5' : o.color);
    m.transparent = o.hole;
    m.opacity = o.hole ? 0.35 : 1;
    m.depthWrite = !o.hole;
    m.wireframe = wire;
  }

  // Red tint on faces that hang more than 45 degrees.
  function tint(mesh) {
    const g = mesh.geometry;
    const n = g.getAttribute('normal');
    if (!showOverhang) {
      mesh.material.vertexColors = false;
      mesh.material.needsUpdate = true;
      return;
    }
    mesh.geometry = g.userData.own ? g : g.clone();
    mesh.geometry.userData.own = true;
    const colors = new Float32Array(n.count * 3);
    const base = mesh.material.color.clone();
    const red = new THREE.Color('#e5484d');
    const v = new THREE.Vector3();
    mesh.updateMatrixWorld();
    const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const pos = mesh.geometry.getAttribute('position');
    const p = new THREE.Vector3();
    for (let i = 0; i < n.count; i++) {
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
      p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const c = v.z < -0.72 && p.z > 0.3 ? red : base;
      colors.set([c.r, c.g, c.b], i * 3);
    }
    mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    mesh.material.vertexColors = true;
    mesh.material.color.set('#ffffff');
    mesh.material.needsUpdate = true;
  }

  function sync(list, byClaude) {
    const seen = new Set();
    for (const o of list) {
      seen.add(o.id);
      const g = o.vertices ? geometry(o) : geometries.get(o.key);
      let mesh = objects.get(o.id);
      const target = new THREE.Vector3(...o.position);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rotation.map(THREE.MathUtils.degToRad), 'ZYX'));
      if (!mesh) {
        mesh = new THREE.Mesh(g, material(o));
        mesh.castShadow = mesh.receiveShadow = true;
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), new THREE.LineBasicMaterial({ color: '#0b1214', transparent: true, opacity: 0.28, clippingPlanes: [clip] }));
        mesh.add(edges);
        mesh.userData.edges = edges;
        mesh.quaternion.copy(q);
        const from = target.clone().add(new THREE.Vector3(0, 0, byClaude ? 60 : 18));
        mesh.position.copy(from);
        mesh.scale.setScalar(0.01);
        tween(byClaude ? 750 : 420, k => { mesh.position.lerpVectors(from, target, Math.min(k, 1)); mesh.scale.setScalar(Math.max(k, 0.01)); }, back);
        if (byClaude) tween(1600, k => mesh.material.emissive.setRGB(0.1 * (1 - k), 0.55 * (1 - k), 0.5 * (1 - k)));
        scene.add(mesh);
        objects.set(o.id, mesh);
      } else {
        if (mesh.userData.key !== o.key) {
          mesh.geometry = g;
          mesh.userData.edges.geometry.dispose();
          mesh.userData.edges.geometry = new THREE.EdgesGeometry(g, 30);
        }
        paint(mesh.material, o);
        const p0 = mesh.position.clone(), q0 = mesh.quaternion.clone();
        if (p0.distanceTo(target) > 0.001 || q0.angleTo(q) > 0.001) {
          tween(byClaude ? 600 : 260, k => { mesh.position.lerpVectors(p0, target, k); mesh.quaternion.slerpQuaternions(q0, q, k); });
        }
        mesh.scale.setScalar(1);
      }
      mesh.userData.key = o.key;
      mesh.userData.data = o;
      mesh.visible = !o.hidden;

      if (showOverhang) setTimeout(() => tint(mesh), 700); else mesh.material.vertexColors = false;
    }
    for (const [id, mesh] of objects) {
      if (seen.has(id)) continue;
      objects.delete(id);
      tween(200, k => mesh.scale.setScalar(Math.max(1 - k, 0.01)));
      setTimeout(() => { scene.remove(mesh); mesh.material.dispose(); }, reduce.matches ? 5 : 210);
    }
    select(selected.filter(id => objects.has(id)));
  }

  const gizmo = new TransformControls(camera, renderer.domElement);
  const helper = gizmo.getHelper();
  scene.add(helper);
  gizmo.addEventListener('dragging-changed', e => {
    orbit.enabled = !e.value;
    const m = gizmo.object;
    if (e.value || !m) return;
    const o = m.userData.data;
    const euler = new THREE.Euler().setFromQuaternion(m.quaternion, 'ZYX');
    const round = v => Math.round(v * 1000) / 1000;
    onTransform(o.id, {
      position: m.position.toArray().map(round),
      rotation: [euler.x, euler.y, euler.z].map(v => round(THREE.MathUtils.radToDeg(v))),
      size: o.size.map((s, i) => round(Math.max(0.1, s * Math.abs(m.scale.getComponent(i))))),
    });
  });

  function select(ids) {
    selected = ids;
    for (const [id, m] of objects) {
      const on = ids.includes(id);
      m.userData.edges.material.color.set(on ? css('--accent') : '#0b1214');
      m.userData.edges.material.opacity = on ? 1 : 0.28;
    }
    const one = ids.length === 1 && objects.get(ids[0]);
    // Phones only view, so no drag handles there.
    if (one && !facePick && !one.userData.data.locked && innerWidth > 760) gizmo.attach(one);
    else gizmo.detach();
  }

  // Picking a face, used by the bore tool and "lay flat".
  let facePick = null; // { radius, snap }
  const marker = new THREE.Group();
  const markerLine = new THREE.LineBasicMaterial({ color: '#f2b84b', depthTest: false, transparent: true });
  const circle = new THREE.BufferGeometry().setFromPoints([...Array(48).keys()].map(i => new THREE.Vector3(Math.cos(i / 48 * Math.PI * 2), Math.sin(i / 48 * Math.PI * 2), 0)));
  const ring = new THREE.LineLoop(circle, markerLine);
  const cross = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([[-1.4, 0, 0], [1.4, 0, 0], [0, -1.4, 0], [0, 1.4, 0]].map(v => new THREE.Vector3(...v))), markerLine);
  marker.add(ring, cross);
  marker.renderOrder = 9;
  marker.visible = false;
  scene.add(marker);

  function faceAt(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects([...objects.values()].filter(m => m.visible && !m.userData.data.hole && !m.userData.data.locked), false)[0];
    if (!hit) return null;
    const mesh = hit.object;
    const normal = hit.face.normal.clone().normalize();
    const point = mesh.worldToLocal(hit.point.clone());
    // Snap across the face: to its middle when close, otherwise to the grid.
    const flat = Math.max(Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)) > 0.99;
    if (flat) {
      for (const axis of ['x', 'y', 'z']) {
        if (Math.abs(normal[axis]) > 0.99) continue;
        if (Math.abs(point[axis]) < 1.5) point[axis] = 0;
        else if (facePick.snap) point[axis] = Math.round(point[axis] / facePick.snap) * facePick.snap;
      }
    }
    const world = mesh.localToWorld(point.clone());
    const worldNormal = normal.clone().applyQuaternion(mesh.quaternion);
    return { id: mesh.userData.data.id, point, normal, world, worldNormal };
  }
  renderer.domElement.addEventListener('pointermove', e => {
    if (!facePick) return;
    const f = faceAt(e);
    marker.visible = !!f;
    if (!f) return;
    marker.position.copy(f.world).addScaledVector(f.worldNormal, 0.05);
    marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.worldNormal);
    marker.scale.setScalar(facePick.radius);
  });

  const dimensions = createDimensions(el, scene, camera, onDimension);
  let exploded = false;

  // Measuring
  let measuring = false;
  let first = null;
  const ruler = new THREE.Group();
  scene.add(ruler);
  const dot = p => {
    const s = new THREE.Mesh(new THREE.SphereGeometry(1.2), new THREE.MeshBasicMaterial({ color: '#f2b84b', depthTest: false }));
    s.position.copy(p);
    s.renderOrder = 5;
    ruler.add(s);
  };
  function measureAt(hit) {
    const p = hit.point.clone();
    // Snap to the closest corner of the hit face.
    for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
      const v = new THREE.Vector3().fromBufferAttribute(hit.object.geometry.getAttribute('position'), i).applyMatrix4(hit.object.matrixWorld);
      if (v.distanceTo(hit.point) < 2.5) p.copy(v);
    }
    if (!first) {
      ruler.clear();
      first = p;
      dot(p);
      onMeasure(null);
    } else {
      dot(p);
      ruler.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([first, p]), new THREE.LineBasicMaterial({ color: '#f2b84b', depthTest: false })));
      onMeasure({ length: first.distanceTo(p), delta: p.clone().sub(first).toArray() });
      first = null;
    }
  }

  const ray = new THREE.Raycaster();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || gizmo.axis) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects([...objects.values()].filter(m => m.visible), false)[0];
    if (facePick) { const f = faceAt(e); if (f) onFace(f); return; }
    if (measuring) { if (hit) measureAt(hit); return; }
    const id = hit?.object.userData.data.id;
    if (id === undefined) onSelect([]);
    else if (e.shiftKey) onSelect(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]);
    else onSelect([id]);
  });

  function zoom(factor) {
    const offset = camera.position.clone().sub(orbit.target);
    offset.setLength(THREE.MathUtils.clamp(offset.length() * factor, 15, 3000));
    camera.position.copy(orbit.target).add(offset);
  }
  renderer.domElement.addEventListener('wheel', e => {
    e.preventDefault();
    const mode = localStorage.getItem('input') || 'auto';
    const pad = mode === 'touchpad' || (mode === 'auto' && e.deltaMode === 0 && (e.deltaX !== 0 || Math.abs(e.deltaY) < 50));
    if (e.ctrlKey) return zoom(Math.exp(e.deltaY * 0.01)); // pinch keeps its direction
    if (!pad) return zoom(Math.exp(e.deltaY * (localStorage.getItem('zoomdir') === '1' ? -0.0012 : 0.0012)));
    const offset = camera.position.clone().sub(orbit.target);
    if (e.shiftKey) {
      const scale = offset.length() * 0.0012;
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
      const move = right.multiplyScalar(e.deltaX * scale).add(up.multiplyScalar(-e.deltaY * scale));
      camera.position.add(move);
      orbit.target.add(move);
    } else {
      const radius = offset.length();
      const theta = Math.atan2(offset.y, offset.x) + e.deltaX * 0.006;
      const phi = THREE.MathUtils.clamp(Math.acos(offset.z / radius) + e.deltaY * 0.006, 0.02, Math.PI - 0.02);
      offset.set(Math.sin(phi) * Math.cos(theta), Math.sin(phi) * Math.sin(theta), Math.cos(phi)).multiplyScalar(radius);
      camera.position.copy(orbit.target).add(offset);
    }
  }, { passive: false });

  function fly(position, target) {
    const p0 = camera.position.clone(), t0 = orbit.target.clone();
    tween(650, k => { camera.position.lerpVectors(p0, position, k); orbit.target.lerpVectors(t0, target, k); });
  }
  function frame(direction, everything) {
    const box = new THREE.Box3();
    const chosen = selected.length && !everything ? selected.map(id => objects.get(id)).filter(Boolean) : [...objects.values()];
    for (const m of chosen) {
      const o = m.userData.data;
      m.geometry.computeBoundingBox();
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rotation.map(THREE.MathUtils.degToRad), 'ZYX'));
      box.union(m.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...o.position), q, new THREE.Vector3(1, 1, 1))));
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-60, -60, 0), new THREE.Vector3(60, 60, 30));
    const center = box.getCenter(new THREE.Vector3());
    const size = Math.max(box.getSize(new THREE.Vector3()).length(), 40);
    const dir = direction ? new THREE.Vector3(...direction) : camera.position.clone().sub(orbit.target);
    fly(center.clone().add(dir.normalize().multiplyScalar(size * 2.4)), center);
  }

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = el;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }).observe(el);

  renderer.setAnimationLoop(now => {
    for (const t of tweens) {
      const k = Math.min(1, (now - t.start) / t.duration);
      if (k < 0) continue;
      t.step(t.curve(k));
      if (k === 1) tweens.delete(t);
    }
    orbit.update();
    camera.updateMatrixWorld();
    const single = selected.length === 1 && !facePick && !measuring && !exploded && !paths.children.length && innerWidth > 760;
    dimensions.update(single && localStorage.getItem('dims') !== 'off' ? objects.get(selected[0]) : null, dimensionNames());
    renderer.render(scene, camera);
  });

  // Sliced preview: every line is a solid strand, matte, in the colour of its filament.
  const paths = new THREE.Group();
  scene.add(paths);
  const KIND = ['#f08a3c', '#d9534f', '#a65a2e', '#3f9b6e', '#3f86b8'];
  // A six sided strand, one unit long along X, with a flat top.
  const strand = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, true).rotateZ(-Math.PI / 2).rotateX(Math.PI / 6);
  const matte = new THREE.MeshLambertMaterial({ flatShading: true });
  function toolpaths(sliced, byType) {
    paths.children.forEach(c => c.dispose());
    paths.clear();
    const on = !!sliced;
    for (const m of objects.values()) m.visible = !on && !m.userData.data.hidden;
    if (on) gizmo.detach(); else select(selected);
    if (!on) return;
    const filament = sliced.material.colors.map(c => new THREE.Color(c.color));
    const types = KIND.map(c => new THREE.Color(c));
    const width = sliced.width, height = sliced.layer;
    const at = new THREE.Vector3(), turn = new THREE.Quaternion(), size = new THREE.Vector3();
    const matrix = new THREE.Matrix4(), up = new THREE.Vector3(0, 0, 1), tone = new THREE.Color();
    sliced.layers.forEach((layer, i) => {
      const count = layer.reduce((n, [, , line]) => n + line.length - 1, 0);
      const mesh = new THREE.InstancedMesh(strand, matte, count);
      let n = 0;
      const z = (i + 0.5) * height;
      for (const [kind, colour, line] of layer) {
        tone.copy(byType ? types[kind] : filament[colour] || filament[0]);
        // Outer walls a touch lighter than what lies inside, so the build-up stays readable.
        if (!byType && kind) tone.multiplyScalar(kind === 2 ? 0.72 : 0.86);
        for (let k = 1; k < line.length; k++) {
          const [ax, ay] = line[k - 1], [bx, by] = line[k];
          const length = Math.hypot(bx - ax, by - ay);
          at.set((ax + bx - bed[0]) / 2, (ay + by - bed[1]) / 2, z);
          turn.setFromAxisAngle(up, Math.atan2(by - ay, bx - ax));
          size.set(length + width * 0.4, width, height * 1.12);
          mesh.setMatrixAt(n, matrix.compose(at, turn, size));
          mesh.setColorAt(n++, tone);
        }
      }
      paths.add(mesh);
    });
  }

  theme();
  return {
    sync, select, theme, toolpaths, frame,
    showLayers(n) { paths.children.forEach((c, i) => { c.visible = i < n; }); },
    setBed(b) { bed = b; buildPlate(); },
    setMode(mode) { gizmo.setMode(mode); },
    setSnap(mm) { gizmo.setTranslationSnap(mm || null); gizmo.setRotationSnap(mm ? Math.PI / 12 : null); },
    top() { frame([0, -0.001, 1]); },
    home() { fly(new THREE.Vector3(210, -260, 210), new THREE.Vector3(0, 0, 15)); },
    section(z) { clip.constant = z ?? 1e5; },
    measure(on) { measuring = on; first = null; ruler.clear(); if (on) gizmo.detach(); else select(selected); },
    overhang(on) {
      showOverhang = on;
      for (const m of objects.values()) { paint(m.material, m.userData.data); tint(m); }
    },
    wireframe(on) { wire = on; for (const m of objects.values()) m.material.wireframe = on; },
    height() { const box = new THREE.Box3(); objects.forEach(m => box.expandByObject(m)); return box.isEmpty() ? 0 : box.max.z; },
    turntable(on) { orbit.autoRotate = on; orbit.autoRotateSpeed = 2.4; },
    explode(on) {
      exploded = on;
      // Push every part away from the common centre; turning it off glides back.
      const middle = new THREE.Vector3();
      objects.forEach(m => middle.add(new THREE.Vector3(...m.userData.data.position)));
      middle.divideScalar(objects.size || 1);
      gizmo.detach();
      for (const m of objects.values()) {
        const home = new THREE.Vector3(...m.userData.data.position);
        const target = on ? home.clone().add(home.clone().sub(middle).multiplyScalar(1.2)).setZ(home.z + (home.z - middle.z) * 1.2 + 6) : home;
        const from = m.position.clone();
        tween(600, k => m.position.lerpVectors(from, target, k), back);
      }
      if (!on) select(selected);
    },
    facePick(options) {
      facePick = options;
      marker.visible = false;
      renderer.domElement.style.cursor = options ? 'crosshair' : '';
      select(selected);
    },
    /** The 90 degree turn with the least overhang, then the largest contact area. */
    bestRotation(id) {
      const mesh = objects.get(id);
      const pos = mesh.geometry.getAttribute('position');
      const tri = new THREE.Triangle(), n = new THREE.Vector3();
      let best = null;
      for (const turn of [[0, 0, 0], [180, 0, 0], [90, 0, 0], [-90, 0, 0], [0, 90, 0], [0, -90, 0]]) {
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...turn.map(THREE.MathUtils.degToRad), 'ZYX'));
        const points = [];
        let low = Infinity;
        for (let i = 0; i < pos.count; i++) {
          const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyQuaternion(q);
          low = Math.min(low, v.z);
          points.push(v);
        }
        let overhang = 0, contact = 0;
        for (let i = 0; i < points.length; i += 3) {
          tri.set(points[i], points[i + 1], points[i + 2]);
          tri.getNormal(n);
          if (n.z > -0.72) continue;
          if (Math.max(points[i].z, points[i + 1].z, points[i + 2].z) - low < 0.3) contact += tri.getArea();
          else overhang += tri.getArea();
        }
        const score = overhang - contact * 0.2;
        if (!best || score < best.score - 1e-6) best = { score, turn };
      }
      return best.turn;
    },
    screenshot() { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
  };
}
