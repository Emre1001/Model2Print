// Dimension lines around the selection, with numbers you can click to type the wanted size.
import * as THREE from 'three';

const COLOURS = { x: '#f0616d', y: '#5fcf8c', z: '#6aa8ff', lift: '#f2b84b' };
const AXIS = ['x', 'y', 'z'];

export function createDimensions(el, scene, camera, onEdit) {
  const lines = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }),
  );
  lines.renderOrder = 10;
  lines.frustumCulled = false;
  scene.add(lines);

  const labels = Object.fromEntries(Object.keys(COLOURS).map(key => {
    const b = document.createElement('button');
    b.className = `dim ${key}`;
    b.type = 'button';
    b.hidden = true;
    el.appendChild(b);
    return [key, b];
  }));
  let current = null; // the object data the labels refer to
  let editing = null;

  function close() {
    editing?.input.remove();
    editing = null;
  }

  for (const [key, button] of Object.entries(labels)) {
    button.addEventListener('click', () => {
      close();
      if (!current || current.data.locked) return;
      const input = document.createElement('input');
      input.className = `dim-input ${key}`;
      input.type = 'text';
      input.inputMode = 'decimal';
      input.value = button.dataset.value;
      input.setAttribute('aria-label', button.title);
      input.style.left = button.style.left;
      input.style.top = button.style.top;
      el.appendChild(input);
      editing = { input, key, id: current.data.id };
      input.focus();
      input.select();
      const commit = () => {
        if (editing?.input !== input) return;
        // German users type a comma.
        const value = Number(input.value.trim().replace(',', '.'));
        const { id } = editing;
        const before = Number(button.dataset.value);
        close();
        if (Number.isFinite(value) && value !== before && (key === 'lift' || value > 0)) onEdit(id, key === 'lift' ? 'lift' : AXIS.indexOf(key), value);
      };
      input.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Escape') return close();
        if (e.key === 'Enter') commit();
        // Tab jumps to the next measure.
        if (e.key === 'Tab') {
          e.preventDefault();
          const order = Object.keys(labels).filter(k => !labels[k].hidden);
          const next = order[(order.indexOf(key) + 1) % order.length];
          commit();
          setTimeout(() => labels[next].click(), 120);
        }
      });
      input.addEventListener('blur', commit);
    });
  }

  function hide() {
    lines.visible = false;
    for (const b of Object.values(labels)) b.hidden = true;
    close();
    current = null;
  }

  const v = new THREE.Vector3();
  function place(button, world, value, title) {
    v.copy(world).project(camera);
    // Keep numbers clear of the toolbars so they can always be clicked.
    const x = Math.min(Math.max((v.x + 1) / 2 * el.clientWidth, 44), el.clientWidth - 44);
    const y = Math.min(Math.max((1 - v.y) / 2 * el.clientHeight, 70), el.clientHeight - 74);
    button.hidden = v.z > 1;
    button.style.left = `${x}px`;
    button.style.top = `${y}px`;
    const text = String(Math.round(value * 100) / 100);
    if (button.dataset.value !== text) {
      button.dataset.value = text;
      button.textContent = `${text} mm`;
    }
    button.title = title;
  }

  /** Call every frame with the single selected mesh (or null). */
  function update(mesh, names) {
    const data = mesh?.userData.data;
    if (!data || !mesh.visible) return hide();
    if (editing && editing.id !== data.id) close();
    current = { data };
    lines.visible = true;
    mesh.updateMatrixWorld();

    const size = data.size.map((s, i) => s * Math.abs(mesh.scale.getComponent(i)));
    const half = data.size.map(s => s / 2);
    // Put the lines on the sides that face the camera.
    const local = mesh.worldToLocal(camera.position.clone());
    const sx = local.x >= 0 ? 1 : -1;
    const sy = local.y >= 0 ? 1 : -1;
    const gap = Math.max(2, camera.position.distanceTo(mesh.position) * 0.022);
    const [hx, hy, hz] = half;
    const specs = [
      { key: 'x', axis: 0, from: [-hx, sy * hy, -hz], to: [hx, sy * hy, -hz], out: [0, sy, 0] },
      { key: 'y', axis: 1, from: [sx * hx, -hy, -hz], to: [sx * hx, hy, -hz], out: [sx, 0, 0] },
      { key: 'z', axis: 2, from: [-sx * hx, sy * hy, -hz], to: [-sx * hx, sy * hy, hz], out: [-sx, 0, 0] },
    ];
    const pos = [], col = [];
    const colour = new THREE.Color();
    const push = (key, ...points) => {
      colour.set(COLOURS[key]);
      for (const p of points) { pos.push(p.x, p.y, p.z); col.push(colour.r, colour.g, colour.b); }
    };
    for (const s of specs) {
      const a = mesh.localToWorld(new THREE.Vector3(...s.from));
      const b = mesh.localToWorld(new THREE.Vector3(...s.to));
      const out = new THREE.Vector3(...s.out).applyQuaternion(mesh.quaternion);
      const a2 = a.clone().addScaledVector(out, gap);
      const b2 = b.clone().addScaledVector(out, gap);
      push(s.key, a, a2.clone().addScaledVector(out, gap * 0.35));
      push(s.key, b, b2.clone().addScaledVector(out, gap * 0.35));
      push(s.key, a2, b2);
      // Arrow heads.
      const along = b2.clone().sub(a2).normalize();
      const head = Math.min(gap * 0.6, a2.distanceTo(b2) / 3);
      for (const [tip, sign] of [[a2, 1], [b2, -1]]) {
        for (const side of [0.45, -0.45]) push(s.key, tip, tip.clone().addScaledVector(along, sign * head).addScaledVector(out, head * side));
      }
      place(labels[s.key], a2.add(b2).multiplyScalar(0.5).addScaledVector(out, gap * 0.4), size[s.axis], names[s.axis]);
    }
    // Height above the plate, like a floating part in the air.
    const box = new THREE.Box3().setFromObject(mesh);
    if (Math.abs(box.min.z) > 0.01) {
      const foot = new THREE.Vector3(mesh.position.x, mesh.position.y, 0);
      const under = new THREE.Vector3(mesh.position.x, mesh.position.y, box.min.z);
      push('lift', foot, under);
      place(labels.lift, foot.clone().lerp(under, 0.5), box.min.z, names[3]);
    } else labels.lift.hidden = true;

    lines.geometry.dispose();
    lines.geometry = new THREE.BufferGeometry();
    lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    lines.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  }

  return { update, hide };
}
