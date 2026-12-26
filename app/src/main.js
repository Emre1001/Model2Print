import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { getVersion } from '@tauri-apps/api/app';
import { createElement, icons } from 'lucide';
import { TTFLoader } from 'three/examples/jsm/loaders/TTFLoader.js';
import { Font } from 'three/examples/jsm/loaders/FontLoader.js';
import { Euler, ExtrudeGeometry, MathUtils, Quaternion, Vector3 } from 'three';
import './motion.css';
import './motion.js';
import './style.css';
import { t, language } from './i18n.js';
import { createViewport } from './viewport.js';
import { TEMPLATES, SCREWS, MAGNETS, hardware } from './templates.js';
import { CATALOG, CATEGORIES, MATERIALS } from './catalog.js';

const Motion = window.Motion;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const store = {
  get: (k, fallback) => { try { return JSON.parse(localStorage.getItem('m2p-' + k)) ?? fallback; } catch { return fallback; } },
  set: (k, v) => localStorage.setItem('m2p-' + k, JSON.stringify(v)),
};
const ico = name => `<i data-i="${name}"></i>`;
function icons_(root = document) {
  for (const el of $$('i[data-i]', root)) {
    const name = el.dataset.i.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join('');
    el.replaceWith(createElement(icons[name] || icons.Circle));
  }
}
const html = (el, content) => { el.innerHTML = content; icons_(el); };

// ---------------------------------------------------------------- printer profiles
const PROFILES = {
  'Bambu Lab A1 mini': [180, 180, 180], 'Bambu Lab A1': [256, 256, 256], 'Bambu Lab P1P / P1S': [256, 256, 256], 'Bambu Lab P2S': [256, 256, 256],
  'Bambu Lab X1C / X1E': [256, 256, 256], 'Bambu Lab H2S': [340, 320, 340], 'Bambu Lab H2D': [325, 320, 325],
  'Creality Ender-3 V3 / SE / KE': [220, 220, 240], 'Creality K1 / K1C': [220, 220, 250], 'Creality K1 Max': [300, 300, 300], 'Creality K2 Plus': [350, 350, 350], 'Creality Hi': [260, 260, 300], 'Creality CR-10 SE': [220, 220, 265],
  'Anycubic Kobra 2 Neo': [220, 220, 250], 'Anycubic Kobra 2 Max': [420, 420, 500], 'Anycubic Kobra 3': [250, 250, 260], 'Anycubic Kobra S1': [250, 250, 250], 'Anycubic Kobra 3 Max': [420, 420, 500],
  'Generic 220': [220, 220, 250],
};

// ---------------------------------------------------------------- state
let objects = [];
let selected = [];
let tab = 'design';
let level = store.get('level', 'beginner');
let tool = 'translate';
let sliced = null;
let byType = false;
let clipboard = [];
let faceTool = null; // 'drill' or 'layflat'
const drill = store.get('drill', { diameter: 5, depth: 0, head: false });
const RANK = { beginner: 0, medium: 1, pro: 2 };
const atLeast = l => RANK[level] >= RANK[l];
const known = new Set();
const slicer = store.get('slicer', {
  profile: 'Generic 220', filament: 'PLA', layer: 0.2, line: 0.42, walls: 3, top: 5, bottom: 4, infill: 15, pattern: 'grid', support: 'none',
  support_angle: 45, support_density: 0.15, brim: 0, nozzle_temp: 210, bed_temp: 60, speed: 80, quiet: false,
  flush: 140, flush_into_infill: false, flush_into_object: false, price: 20, spool: 1000,
});
const isBambu = () => slicer.profile.startsWith('Bambu');

// ---------------------------------------------------------------- feedback
function toast(text, error) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.textContent = text;
  $('.toasts').append(el);
  Motion.spring(el, { from: 'end' });
  setTimeout(() => Motion.exit(el, { to: 'end', remove: true }), error ? 6000 : 2600);
}
const call = (cmd, args) => invoke(cmd, args).catch(e => { toast(String(e), true); throw e; });
// Everything one click or key press does is undone in one go.
let gesture = Date.now();
for (const type of ['pointerup', 'keydown']) addEventListener(type, () => gesture++, true);
const op = (name, args = {}) => call('op', { name, args, step: gesture });

/** A small form in a dialog. Resolves with the values, or null when cancelled. */
function ask(title, fields, ok = t('ok')) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    html(d, `<form method="dialog"><h3>${esc(title)}</h3>${fields.map(f => `<label class="field"><span>${esc(f.label)}</span>${
      f.options ? `<select name="${f.key}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === f.value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
        : f.area ? `<textarea name="${f.key}">${esc(f.value)}</textarea>`
          : `<input name="${f.key}" type="${f.type || 'text'}" value="${esc(f.value)}" step="any" ${f.min != null ? `min="${f.min}"` : ''} />`}</label>`).join('')}
      <div class="actions"><button class="btn ghost" value="no" formnovalidate>${t('cancel')}</button><button class="btn primary" value="yes">${esc(ok)}</button></div></form>`);
    document.body.append(d);
    d.showModal();
    Motion.spring(d, { from: 'bottom' });
    d.addEventListener('close', () => {
      resolve(d.returnValue === 'yes' ? Object.fromEntries(new FormData($('form', d))) : null);
      d.remove();
    });
  });
}

// ---------------------------------------------------------------- theme (circular reveal)
const dark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme(pref, origin) {
  const root = document.documentElement;
  const theme = pref === 'dark' || (pref === 'system' && dark.matches) ? 'dark' : 'light';
  localStorage.setItem('theme', pref);
  const set = () => { root.dataset.theme = theme; view?.theme(); };
  if (root.dataset.theme === theme || root.classList.contains('calm') || matchMedia('(prefers-reduced-motion: reduce)').matches || !document.startViewTransition) return set();
  root.classList.add('theme-switching');
  if (origin) root.classList.add('theme-reveal');
  const tr = document.startViewTransition(set);
  if (origin) {
    const { x, y } = origin;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    tr.ready.then(() => root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 700, easing: 'cubic-bezier(.22,1,.36,1)', pseudoElement: '::view-transition-new(root)' }));
  }
  tr.finished.finally(() => root.classList.remove('theme-switching', 'theme-reveal'));
}
document.documentElement.dataset.theme = (() => { const p = localStorage.getItem('theme') || 'system'; return p === 'dark' || (p === 'system' && dark.matches) ? 'dark' : 'light'; })();
dark.addEventListener('change', () => { if ((localStorage.getItem('theme') || 'system') === 'system') applyTheme('system'); });

// ---------------------------------------------------------------- shell
const TABS = [['design', 'shapes'], ['slice', 'layers'], ['printers', 'printer'], ['library', 'library'], ['settings', 'settings']];
const LOGO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#96e2d6" d="M12 2l9 5-9 5-9-5z"/><path fill="#3ca69e" d="M3 7l9 5v10l-9-5z"/><path fill="#247070" d="M21 7l-9 5v10l9-5z"/></svg>');
let view;

function shell() {
  document.documentElement.lang = language();
  html(document.body, `
    <header>
      <div class="brand"><img src="${LOGO}" alt="" /><span>Model2Print</span></div>
      <nav role="tablist"><div class="indicator"></div>${TABS.map(([id, icon]) => `<button role="tab" data-tab="${id}" aria-selected="${id === tab}" title="${t(id)}">${ico(icon)}<span>${t(id)}</span></button>`).join('')}</nav>
      <div class="tools-right">
        <button class="btn ghost icon edit" data-act="undo" title="${t('undo')}" aria-label="${t('undo')}">${ico('undo-2')}</button>
        <button class="btn ghost icon edit" data-act="redo" title="${t('redo')}" aria-label="${t('redo')}">${ico('redo-2')}</button>
        <button class="btn ghost icon" data-act="import" title="${t('import')}" aria-label="${t('import')}">${ico('file-down')}</button>
        <button class="btn ghost icon" data-act="export" title="${t('export')}" aria-label="${t('export')}">${ico('file-up')}</button>
        <button class="btn ghost icon" data-act="print" title="${t('printGo')}" aria-label="${t('printGo')}">${ico('printer-check')}</button>
        <button class="btn ghost icon" data-act="commands" title="${t('commands')}" aria-label="${t('commands')}">${ico('search')}</button>
      </div>
    </header>
    <main>
      <aside class="left"></aside>
      <section class="stage"><div id="view"></div><div class="bar topbar"></div><div class="bar bottom"></div>
        <div class="pill claude" hidden>${t('claude')}</div><div class="pill" id="readout" hidden></div><div class="drillbar" hidden></div></section>
      <aside class="right"></aside>
      <section class="page" hidden><div class="inner"></div></section>
    </main>
    <div class="toasts" aria-live="polite"></div>`);
  view = createViewport($('#view'), {
    onSelect: ids => select(ids),
    onTransform: (id, patch) => after(op('update', { id, ...patch })),
    onDimension: resizeTo,
    onFace: useFace,
    dimensionNames: () => [t('dimX'), t('dimY'), t('dimZ'), t('dimLift')],
    onMeasure: m => readout(m && `${m.length.toFixed(2)} mm · ΔX ${m.delta[0].toFixed(2)} · ΔY ${m.delta[1].toFixed(2)} · ΔZ ${m.delta[2].toFixed(2)}`),
  });
  view.setBed(PROFILES[slicer.profile] || PROFILES['Generic 220']);
}

/** A number on a dimension line was changed. The opposite side stays where it is. */
function resizeTo(id, axis, value) {
  const o = objects.find(x => x.id === id);
  if (!o) return;
  if (axis === 'lift') return after(op('drop', { ids: [id] }).then(() => refresh()).then(() => {
    const now = objects.find(x => x.id === id);
    return op('update', { id, position: [now.position[0], now.position[1], now.position[2] + value] });
  }));
  const size = o.size.map((s, i) => (i === axis ? value : s));
  const grow = new Vector3().setComponent(axis, (value - o.size[axis]) / 2)
    .applyEuler(new Euler(...o.rotation.map(MathUtils.degToRad), 'ZYX'));
  const position = o.position.map((p, i) => +(p + grow.getComponent(i)).toFixed(4));
  return after(op('update', { id, size, position }));
}

// ---------------------------------------------------------------- bores and lay flat
function setFaceTool(next) {
  faceTool = next;
  if (next && toggles.measure) toggle('measure');
  view.facePick(next && { radius: next === 'drill' ? drill.diameter / 2 : 4, snap: store.get('snap', 1) });
  renderBars();
  const bar = $('.drillbar');
  bar.hidden = !next;
  if (!next) return;
  renderDrillbar();
  Motion.spring(bar, { from: 'bottom' });
}

function renderDrillbar() {
  const bar = $('.drillbar');
  if (faceTool === 'layflat') {
    html(bar, `<span>${t('layflatHint')}</span><button class="btn ghost" data-act="face-done">${t('cancel')}</button>`);
    return;
  }
  html(bar, `<span class="muted">${t('drillHint')}</span>
    <div class="row tight">${Object.entries(SCREWS).map(([k, v]) => `<button class="btn ${v[0] === drill.diameter ? 'on' : ''}" data-act="drill-size" data-value="${k}">${k}</button>`).join('')}</div>
    <div class="row">
      <label>Ø <input type="number" min="0.4" step="0.1" data-drill="diameter" value="${drill.diameter}" /> mm</label>
      <label>${t('drillDepth')} <input type="number" min="0" step="0.5" data-drill="depth" value="${drill.depth}" /> ${drill.depth ? 'mm' : t('through')}</label>
      <label><input type="checkbox" data-drill="head" ${drill.head ? 'checked' : ''} /> ${t('counterbore')}</label>
      <button class="btn primary" data-act="face-done">${ico('check')}${t('ready')}</button>
    </div>`);
}

function setDrill(key, value) {
  drill[key] = value;
  store.set('drill', drill);
  view.facePick({ radius: drill.diameter / 2, snap: store.get('snap', 1) });
  renderDrillbar();
}

function useFace(face) {
  const o = objects.find(x => x.id === face.id);
  if (!o) return;
  if (faceTool === 'layflat') {
    const turn = new Quaternion().setFromUnitVectors(face.worldNormal.clone().normalize(), new Vector3(0, 0, -1));
    const q = new Quaternion().setFromEuler(new Euler(...o.rotation.map(MathUtils.degToRad), 'ZYX')).premultiply(turn);
    const e = new Euler().setFromQuaternion(q, 'ZYX');
    setFaceTool(null);
    return after(op('update', { id: o.id, rotation: [e.x, e.y, e.z].map(v => +MathUtils.radToDeg(v).toFixed(3)) }).then(() => op('drop', { ids: [o.id] })));
  }
  if (!(drill.diameter > 0)) return toast(t('drillBad'), true);
  // Bores are stored before mirroring, so undo the mirror here.
  const flip = i => (o.mirror[i] ? -1 : 1);
  const at = face.point.toArray().map((v, i) => +(v * flip(i) / o.size[i]).toFixed(6));
  const dir = face.normal.toArray().map((v, i) => +(-v * flip(i)).toFixed(6));
  const size = Object.values(SCREWS).find(v => v[0] === drill.diameter);
  const head = drill.head ? { head_diameter: size ? size[1] + 0.4 : drill.diameter * 1.9, head_depth: size ? size[2] : drill.diameter } : {};
  return after(op('update', { id: o.id, drills: [...o.drills, { at, dir, diameter: drill.diameter, depth: drill.depth, ...head }] }));
}

// ---------------------------------------------------------------- free space
/** Moves freshly added parts next to the others if they would overlap. */
async function settle(ids) {
  const mine = objects.filter(o => ids.includes(o.id));
  const others = objects.filter(o => !ids.includes(o.id) && !o.hidden);
  if (!others.length || mine.every(o => o.hole)) return;
  const box = list => [0, 1].map(i => [Math.min(...list.map(o => o.position[i] - o.size[i] / 2)), Math.max(...list.map(o => o.position[i] + o.size[i] / 2))]);
  const m = box(mine);
  const overlaps = others.some(o => [0, 1].every(i => m[i][0] < o.position[i] + o.size[i] / 2 && m[i][1] > o.position[i] - o.size[i] / 2));
  if (!overlaps) return;
  // Right, left, behind or in front of everything: whichever stays closest to the middle.
  const all = box(others), gap = 8;
  const moves = [[all[0][1] + gap - m[0][0], 0], [all[0][0] - gap - m[0][1], 0], [0, all[1][1] + gap - m[1][0]], [0, all[1][0] - gap - m[1][1]]];
  const middle = i => (m[i][0] + m[i][1]) / 2;
  const [dx, dy] = moves.sort((a, b) => Math.hypot(middle(0) + a[0], middle(1) + a[1]) - Math.hypot(middle(0) + b[0], middle(1) + b[1]))[0];
  for (const o of mine) await op('update', { id: o.id, position: [o.position[0] + dx, o.position[1] + dy, o.position[2]] });
  await refresh();
}

// ---------------------------------------------------------------- more tools
async function addBenchy() {
  const r = await call('add_benchy', { step: gesture });
  await refresh();
  await settle([r.id]);
  select([r.id]);
  view.frame(null, true);
}
const ROUNDABLE = ['box', 'roundbox', 'cylinder', 'prism'];
const chosen = () => selected.map(id => objects.find(o => o.id === id)).filter(Boolean);

const TOOLS = {
  edges: async () => {
    if (!need()) return;
    const list = chosen().filter(o => ROUNDABLE.includes(o.shape));
    if (!list.length) return toast(t('edgeNone'), true);
    const v = await ask(t('edges'), [{ key: 'edge', label: t('edge'), value: list[0].edge || 2, type: 'number', min: 0 }, { key: 'style', label: t('style'), value: list[0].chamfer ? 'chamfer' : 'round', options: [['round', t('roundStyle')], ['chamfer', t('chamfer')]] }], t('ok'));
    if (v) after((async () => { for (const o of list) await op('update', { id: o.id, edge: Math.max(0, +v.edge), chamfer: v.style === 'chamfer' }); })());
  },
  benchy: addBenchy,
  drill: () => setFaceTool(faceTool === 'drill' ? null : 'drill'),
  layflat: () => setFaceTool(faceTool === 'layflat' ? null : 'layflat'),
  'face-done': () => setFaceTool(null),
  'drill-size': v => setDrill('diameter', SCREWS[v][0]),
  'drill-remove': v => { const o = chosen()[0]; return after(op('update', { id: o.id, drills: o.drills.filter((_, i) => i !== +v) })); },
  orient: () => need() && after(each(o => op('update', { id: o.id, rotation: view.bestRotation(o.id) }).then(() => op('drop', { ids: [o.id] })))),
  center: () => need() && after(each(o => op('update', { id: o.id, position: [0, 0, o.position[2]] }))),
  round: () => need() && after(each(o => op('update', { id: o.id, size: o.size.map(v => Math.max(1, Math.round(v))) }))),
  rainbow: () => {
    const list = (selected.length ? chosen() : objects).filter(o => !o.hole);
    return after((async () => { for (const [i, o] of list.entries()) await op('update', { id: o.id, color: COLORS[i % COLORS.length] }); })());
  },
  stack: () => {
    if (!need(2)) return;
    // Every further selection is put on top of the one before, centred.
    const [base, ...rest] = chosen();
    let top = base.position[2] + base.size[2] / 2;
    return after((async () => {
      for (const o of rest) {
        await op('update', { id: o.id, position: [base.position[0], base.position[1], top + o.size[2] / 2] });
        top += o.size[2];
      }
    })());
  },
  percent: async () => {
    if (!need()) return;
    const v = await ask(t('percent'), [{ key: 'p', label: '%', value: 100, type: 'number', min: 1 }]);
    if (v && +v.p > 0) after(each(o => op('update', { id: o.id, size: o.size.map(s => +(s * v.p / 100).toFixed(3)), position: [o.position[0], o.position[1], o.position[2] * v.p / 100] })));
  },
  fill: async () => {
    if (!need()) return;
    const o = chosen()[0];
    const [w, d] = PROFILES[slicer.profile] || PROFILES['Generic 220'];
    const count = Math.min(60, Math.floor((w - 10) / (o.size[0] + 4)) * Math.floor((d - 10) / (o.size[1] + 4)));
    if (count < 2) return toast(t('fillNone'), true);
    await op('array', { id: o.id, count, step: [0, 0, 0] });
    await op('arrange', { width: w - 8 });
    await refresh();
    view.frame(null, true);
    toast(`${count} × ${o.name}`);
  },
};

function readout(text) {
  const el = $('#readout');
  el.hidden = !text;
  el.textContent = text || '';
  if (text) Motion.spring(el, { from: 'bottom' });
}

function indicator(container) {
  const on = $('[aria-selected="true"]', container);
  const bar = $('.indicator', container);
  if (!on || !bar) return;
  bar.style.width = on.offsetWidth + 'px';
  bar.style.translate = on.offsetLeft + 'px 0';
}

function setTab(next) {
  const order = TABS.map(x => x[0]);
  const forward = order.indexOf(next) >= order.indexOf(tab);
  if (faceTool) setFaceTool(null);
  tab = next;
  $$('nav [data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
  indicator($('header nav'));
  const full = ['printers', 'library', 'settings'].includes(tab);
  $('.page').hidden = !full;
  if (tab !== 'slice') view.toolpaths(null);
  else if (sliced) view.toolpaths(sliced, byType);
  readout(null);
  renderAll();
  const targets = full ? [$('.page .inner')] : [$('aside.left'), $('aside.right')];
  targets.forEach((el, i) => Motion.enter(el, { from: forward ? 'end' : 'start', delay: i * 50 }));
}

// ---------------------------------------------------------------- design panels
const SHAPE_ICONS = { box: 'box', roundbox: 'square', cylinder: 'cylinder', sphere: 'globe', cone: 'cone', pyramid: 'pyramid', tube: 'circle-dot', prism: 'hexagon', torus: 'torus', wedge: 'triangle-right', star: 'star', heart: 'heart', text: 'type', gear: 'cog', thread: 'bolt', spring: 'audio-waveform', extrude: 'pen-tool', revolve: 'rotate-3d' };
const PALETTE = {
  beginner: ['box', 'cylinder', 'sphere', 'cone', 'pyramid', 'roundbox', 'text', 'heart', 'star'],
  medium: ['tube', 'torus', 'wedge', 'prism'],
  pro: ['extrude', 'revolve'],
};
const tile = (act, value, icon, label) => `<button class="tile" data-act="${act}" data-value="${value}">${ico(icon)}<span>${esc(label)}</span></button>`;

function renderPalette() {
  const shapes = Object.entries(PALETTE).filter(([l]) => atLeast(l)).flatMap(([, s]) => s);
  const hw = [['clearance', 'circle'], ['counterbore', 'circle-dot'], ['insert', 'flame'], ['nut', 'hexagon'], ['magnet', 'magnet']];
  const templates = atLeast('medium') ? Object.keys(TEMPLATES) : ['calcube', 'boxlid'];
  html($('aside.left'), `
    <div class="seg" role="tablist"><div class="indicator"></div>${['beginner', 'medium', 'pro'].map(l => `<button role="tab" data-act="level" data-value="${l}" aria-selected="${l === level}">${t('lv_' + l)}</button>`).join('')}</div>
    <p class="muted" style="margin-top:8px">${t('lv_' + level + '_hint')}</p>
    <button class="btn primary wide" data-act="catalog">${ico('package-search')}${t('catalog')} · ${CATALOG.length}</button>
    <h2>${t('shapes')}</h2><div class="palette">${shapes.map(s => tile('shape', s, SHAPE_ICONS[s], t(s))).join('')}</div>
    ${atLeast('medium') ? `<h2>${t('mech')}</h2><div class="palette">${['gear', 'thread', 'spring'].map(s => tile('shape', s, SHAPE_ICONS[s], t(s))).join('')}</div>
    <h2>${t('hardware')}</h2><div class="palette">${hw.map(([h, i]) => tile('hardware', h, i, t(h))).join('')}</div>` : ''}
    <h2>${t('templates')}</h2><div class="palette">${templates.map(x => tile('template', x, 'sparkles', t(x))).join('')}${tile('benchy', '', 'sailboat', '3DBenchy')}${atLeast('medium') ? tile('nametags', '', 'tags', t('nametag')) : ''}</div>`);
  indicator($('aside.left .seg'));
}

const xyz = (key, values) => `<div class="xyz">${values.map((v, i) => `<label><b>${'XYZ'[i]}</b><input type="number" step="any" data-prop="${key}" data-index="${i}" value="${+v.toFixed(3)}" aria-label="${t(key)} ${'XYZ'[i]}" /></label>`).join('')}</div>`;
const number = (key, label, value, step = 'any') => `<label class="field"><span>${label}</span><input type="number" step="${step}" data-prop="${key}" value="${value}" /></label>`;
const button = (act, icon, label, min = 'beginner', cls = '') => atLeast(min) ? `<button class="btn ${cls}" data-act="${act}">${ico(icon)}<span>${label}</span></button>` : '';

function renderInspector() {
  if (tab !== 'design') return;
  const list = objects.map(o => `<button class="item ${selected.includes(o.id) ? 'on' : ''}" data-act="pick" data-value="${o.id}">
    <i class="dot ${o.hole ? 'hole' : ''}" data-color="${esc(o.color)}"></i><span>${esc(o.name)}</span>${o.locked ? ico('lock') : ''}${o.hidden ? ico('eye-off') : ''}</button>`).join('');
  const o = selected.length === 1 && objects.find(x => x.id === selected[0]);
  let props = '';
  if (o) {
    const radiusLabel = { thread: t('pitch'), spring: t('wire'), gear: t('bore'), tube: t('radius'), roundbox: t('radius'), torus: t('radius') }[o.shape];
    props = `<div class="edit">
      <label class="field"><span>${t('name')}</span><input data-prop="name" value="${esc(o.name)}" /></label>
      <h2>${t('size')}</h2>${xyz('size', o.size)}
      <h2>${t('position')}</h2>${xyz('position', o.position)}
      ${atLeast('medium') ? `<h2>${t('rotation')}</h2>${xyz('rotation', o.rotation)}` : ''}
      <label class="field" style="margin-top:10px"><span>${t('color')}</span><input type="color" data-prop="color" value="${esc(o.color)}" /></label>
      <label class="switch"><span>${t('hole')}</span><input type="checkbox" data-prop="hole" ${o.hole ? 'checked' : ''} /></label>
      ${ROUNDABLE.includes(o.shape) ? `${number('edge', t('edge'), o.edge, 0.5)}<label class="switch"><span>${t('chamfer')}</span><input type="checkbox" data-prop="chamfer" ${o.chamfer ? 'checked' : ''} /></label>` : ''}
      ${o.drills.length ? `<h2>${t('drills')}</h2>${o.drills.map((d, i) => `<div class="row" style="flex-wrap:nowrap"><label class="field" style="flex:1"><span>Ø ${i + 1} (mm)</span><input type="number" min="0.4" step="0.1" data-bore="${i}" value="${d.diameter}" /></label><button class="btn ghost icon" data-act="drill-remove" data-value="${i}" title="${t('delete')}" aria-label="${t('delete')}">${ico('x')}</button></div>`).join('')}` : ''}
      ${radiusLabel && atLeast('medium') ? number('radius', radiusLabel, o.radius) : ''}
      ${['gear', 'star', 'spring'].includes(o.shape) ? number('count', t('count'), o.count, 1) : ''}
      ${atLeast('pro') ? number('segments', t('segments'), o.segments, 1) + number('group', t('group'), o.group, 1) : ''}
      ${atLeast('pro') && ['extrude', 'revolve'].includes(o.shape) ? `<label class="field"><span>${t('points')}</span><textarea data-prop="points">${o.points.map(p => p.join(', ')).join('\n')}</textarea></label>` : ''}
    </div>`;
  }
  const actions = selected.length ? `<h2 class="edit">${t('objects')} · ${selected.length}</h2><div class="row edit">
    ${button('duplicate', 'copy', t('duplicate'))}${button('delete', 'trash-2', t('delete'), 'beginner', 'danger')}${button('drop', 'arrow-down-to-line', t('drop'))}
    ${button('edges', 'square-round-corner', t('edges'))}${button('orient', 'wand-sparkles', t('orient'))}${button('center', 'crosshair', t('center'))}${button('percent', 'percent', t('percent'))}
    ${button('stack', 'layers-2', t('stack'), 'medium')}${button('fill', 'layout-grid', t('fill'), 'medium')}${button('rainbow', 'rainbow', t('rainbow'), 'medium')}${button('round', 'ruler', t('round'), 'pro')}
    ${button('mirror', 'flip-horizontal-2', t('mirror'), 'medium')}${button('align', 'align-center-vertical', t('align'), 'medium')}${button('array', 'grip-horizontal', t('array'), 'medium')}
    ${button('circular', 'loader', t('circle'), 'medium')}${button('merge', 'group', t('merge'), 'medium')}${button('split', 'scissors', t('split'), 'pro')}
    ${o?.shape === 'mesh' ? button('simplify', 'shrink', t('simplify')) : ''}${button('lock', 'lock', t('lock'), 'pro')}${button('hide', 'eye-off', t('hide'), 'medium')}</div>` : '';
  html($('aside.right'), `<h2>${t('objects')}</h2>${objects.length ? `<div class="list">${list}</div>` : `<p class="muted">${t('empty')}</p>`}${actions}${props}
    ${objects.length && atLeast('pro') ? `<div class="row edit" style="margin-top:10px">${button('info', 'info', t('volume'))}${button('clear', 'eraser', t('clear'), 'pro', 'danger')}</div>` : ''}`);
  $$('aside.right .dot[data-color]').forEach(d => { if (!d.classList.contains('hole')) d.style.background = d.dataset.color; });
}

const toolButton = (act, icon, label, on = false, extra = '') => `<button class="btn ghost icon ${on ? 'on' : ''} ${extra}" data-act="${act}" title="${label}" aria-label="${label}" aria-pressed="${on}">${ico(icon)}</button>`;
const toggles = { section: false, overhang: false, wireframe: false, measure: false, explode: false, turntable: false };

function renderBars() {
  const top = $('.bar.topbar'), bottom = $('.bar.bottom');
  top.hidden = tab !== 'design';
  if (tab === 'design') {
    html(top, `${toolButton('tool-translate', 'move-3d', t('move'), tool === 'translate', 'edit')}${toolButton('tool-rotate', 'rotate-3d', t('rotate'), tool === 'rotate', 'edit')}${toolButton('tool-scale', 'scaling', t('scale'), tool === 'scale', 'edit')}
      <span class="sep edit"></span>${toolButton('drill', 'drill', t('drill'), faceTool === 'drill', 'edit')}${toolButton('layflat', 'panel-bottom', t('layflat'), faceTool === 'layflat', 'edit')}
      <span class="sep edit"></span><select class="edit" id="snap" title="${t('snap')}" aria-label="${t('snap')}">${[0, 0.1, 0.5, 1, 5].map(v => `<option value="${v}" ${v === store.get('snap', 1) ? 'selected' : ''}>${v ? v + ' mm' : t('snap') + ' –'}</option>`).join('')}</select>
      ${atLeast('medium') ? toolButton('measure', 'ruler', t('measure'), toggles.measure) + toolButton('arrange', 'layout-grid', t('arrange'), false, 'edit') : ''}`);
  }
  html(bottom, `${toolButton('fit', 'maximize', t('fit'))}${toolButton('home', 'house', t('home_view'))}${toolButton('view-top', 'square-arrow-down', t('viewTop'))}
    ${atLeast('medium') ? `<span class="sep"></span>${toolButton('turntable', 'refresh-cw', t('turntable'), toggles.turntable)}${toolButton('shot', 'camera', t('shot'))}${toolButton('card', 'share-2', t('shareCard'))}` : ''}
    ${atLeast('pro') ? `<span class="sep"></span>${toolButton('section', 'slice', t('section'), toggles.section)}${toolButton('overhang', 'triangle-alert', t('overhang'), toggles.overhang)}${toolButton('wireframe', 'grid-3x3', t('wire_view'), toggles.wireframe)}${toolButton('explode', 'expand', t('explode'), toggles.explode)}
    ${toggles.section ? `<input type="range" id="section" min="0" max="${Math.ceil(view.height())}" step="0.1" value="${Math.ceil(view.height() / 2)}" aria-label="${t('height')}" style="width:140px" />` : ''}` : ''}`);
}

// ---------------------------------------------------------------- catalogue
const favourites = () => new Set(store.get('favourites', []));
function catalog() {
  const d = document.createElement('dialog');
  d.className = 'catalog';
  const lang = language();
  html(d, `<div class="row" style="flex-wrap:nowrap"><input type="search" placeholder="${t('search')}" aria-label="${t('search')}" />
    <button class="btn ghost icon" data-close aria-label="${t('cancel')}">${ico('x')}</button></div>
    <div class="row" style="margin:10px 0">${[['fav', '★'], ...Object.entries(CATEGORIES).map(([k, v]) => [k, v[lang]])].map(([k, n]) => `<button class="btn" data-cat="${k}">${esc(n)}</button>`).join('')}</div>
    <div class="list grid"></div>`);
  document.body.append(d);
  const input = $('input', d), list = $('.list', d);
  let category = store.get('category', 'outline');
  const draw = () => {
    const q = input.value.trim().toLowerCase(), fav = favourites();
    const shown = CATALOG.filter(i => q ? i.names[lang].toLowerCase().includes(q) : category === 'fav' ? fav.has(i.id) : i.category === category);
    $$('[data-cat]', d).forEach(b => b.classList.toggle('on', !q && b.dataset.cat === category));
    html(list, shown.map(i => `<div class="entry"><button class="item" data-item="${i.id}"><span>${esc(i.names[lang])}</span></button>
      <button class="btn ghost icon ${fav.has(i.id) ? 'on' : ''}" data-fav="${i.id}" aria-label="${t('favourite')}" title="${t('favourite')}">${ico('star')}</button></div>`).join(''));
    [...list.children].slice(0, 12).forEach((c, n) => Motion.enter(c, { delay: n * 25 }));
  };
  input.addEventListener('input', draw);
  d.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.close !== undefined) d.close();
    if (b.dataset.cat) { category = b.dataset.cat; store.set('category', category); input.value = ''; draw(); }
    if (b.dataset.fav) { const f = favourites(); if (!f.delete(b.dataset.fav)) f.add(b.dataset.fav); store.set('favourites', [...f]); draw(); }
    if (b.dataset.item) { d.close(); addPart(CATALOG.find(i => i.id === b.dataset.item)).catch(() => {}); }
  });
  d.addEventListener('close', () => d.remove());
  d.showModal();
  Motion.spring(d, { from: 'bottom' });
  draw();
}

async function addPart(item) {
  const group = Math.max(0, ...objects.map(o => o.group)) + 1;
  const name = item.names[language()];
  // Place new parts beside what is already on the plate.
  const shift = objects.length ? Math.max(...objects.map(o => o.position[0] + o.size[0] / 2)) + 30 : 0;
  const ids = [];
  for (const part of item.parts(group)) {
    const p = part.position || [0, 0, part.size[2] / 2];
    ids.push((await op('add', { color: COLORS[objects.length % COLORS.length], name, ...part, position: [p[0] + shift, p[1], p[2]] })).id);
  }
  await refresh();
  select(ids);
  view.frame(null, true);
}

// ---------------------------------------------------------------- slice panels
const field = (key, label, attrs = '') => `<label class="field"><span>${label}</span><input type="number" step="any" data-set="${key}" value="${slicer[key]}" ${attrs} /></label>`;
const choice = (key, label, values, names) => `<label class="field"><span>${label}</span><select data-set="${key}">${values.map((v, i) => `<option value="${esc(v)}" ${v === slicer[key] ? 'selected' : ''}>${esc(names ? names[i] : v)}</option>`).join('')}</select></label>`;
const check = (key, label) => `<label class="switch"><span>${label}</span><input type="checkbox" data-set="${key}" ${slicer[key] ? 'checked' : ''} /></label>`;
const PRESETS = { draft: { layer: 0.28, walls: 2, infill: 10 }, standard: { layer: 0.2, walls: 3, infill: 15 }, fine: { layer: 0.12, walls: 3, infill: 15 }, strong: { layer: 0.2, walls: 5, infill: 40 } };

function renderSliceSettings() {
  const patterns = ['grid', 'lines', 'triangles', 'honeycomb', 'gyroid', 'concentric'];
  html($('aside.left'), `
    ${choice('profile', t('printer'), Object.keys(PROFILES))}
    ${choice('filament', t('filament'), Object.keys(MATERIALS))}
    <h2>${t('strength')}</h2><div class="row tight">${Object.keys(PRESETS).map(p => `<button class="btn" data-act="preset" data-value="${p}">${t(p)}</button>`).join('')}</div>
    <label class="field" style="margin-top:12px"><span>${t('infill')}: <b id="infill-label">${slicer.infill} %</b></span><input type="range" min="0" max="100" step="5" data-set="infill" value="${slicer.infill}" /></label>
    ${choice('pattern', t('pattern'), patterns, patterns.map(t))}
    ${choice('support', t('support'), ['none', 'normal', 'tree'], [t('none'), t('normal'), t('tree')])}
    ${check('quiet', t('quiet'))}
    ${atLeast('medium') ? `${field('layer', t('layer'))}${field('walls', t('walls'))}${field('brim', t('brim'))}${field('support_angle', t('angle'))}` : ''}
    ${atLeast('pro') ? `${field('top', t('top'))}${field('bottom', t('bottom'))}${field('nozzle_temp', t('nozzle'))}${field('bed_temp', t('bedT'))}${field('speed', t('speed'))}
      <h2>${t('purge')}</h2>${field('flush', t('flush'))}${check('flush_into_infill', t('flushInfill'))}${check('flush_into_object', t('flushObject'))}<p class="muted">${t('flushHint')}</p>` : ''}`);
}

const minutes = m => m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`;
function renderResult() {
  let result = '';
  if (sliced) {
    const m = sliced.material;
    const row = (label, u, cls = '') => `<span class="${cls}">${label}</span><span class="${cls}">${u.grams.toFixed(1)} g</span><span class="${cls} muted">${minutes(u.minutes)}</span>`;
    const done = new Date(Date.now() + sliced.minutes * 60000).toLocaleTimeString(language(), { hour: '2-digit', minute: '2-digit' });
    const cost = m.total.grams / 1000 * slicer.price;
    result = `
      <div class="card"><div class="muted">${t('time')}</div><div class="big">${minutes(sliced.minutes)}</div><div class="muted">${t('done')} ${done}</div></div>
      <div class="card"><div class="stats">${row(t('part'), m.part)}${row(t('supportM'), m.support)}${row(t('adhesion'), m.adhesion)}${row(t('purge'), m.purge)}${row(t('total'), m.total, 'sum')}</div>
        <p class="muted" style="margin-top:8px">${m.total.metres.toFixed(1)} m ${t('filament')} · ${t('changes')}: ${m.changes}${m.recycled_grams > 0.05 ? ` · ${t('recycled')}: ${m.recycled_grams.toFixed(1)} g` : ''}</p></div>
      ${m.colors.length > 1 ? `<div class="card"><h2>${t('perColor')}</h2>${m.colors.map(c => `<div class="row"><i class="dot" data-color="${esc(c.color)}"></i><span>${c.grams.toFixed(1)} g</span></div>`).join('')}</div>` : ''}
      <div class="card">${t('cost')}: <b>${cost.toFixed(2)} €</b><br><span style="color:var(${m.total.grams > slicer.spool ? '--danger' : '--success'})">${t(m.total.grams > slicer.spool ? 'spoolLow' : 'spoolOk')}</span></div>
      <div class="seg" role="tablist"><div class="indicator"></div>${[['0', 'viewFilament'], ['1', 'viewType']].map(([v, l]) => `<button role="tab" data-act="preview" data-value="${v}" aria-selected="${byType === (v === '1')}">${t(l)}</button>`).join('')}</div>
      ${byType ? `<div class="row legend">${['lineWall', 'lineSkin', 'lineInfill', 'lineSupport', 'lineBrim'].map((k, i) => `<span><i class="dot kind${i}"></i>${t(k)}</span>`).join('')}</div>` : ''}
      <label class="field"><span>${t('layerN')} <b id="layer-label">${sliced.layers.length} / ${sliced.layers.length}</b></span><input type="range" id="layers" min="1" max="${sliced.layers.length}" value="${sliced.layers.length}" /></label>
      <button class="btn wide" data-act="play">${ico('play')}${t('play')}</button>`;
  }
  const history = store.get('history', []);
  html($('aside.right'), `
    <button class="btn primary wide" data-act="slice">${ico('layers')}${t('run')}</button>
    <button class="btn wide" data-act="print" style="margin-top:8px">${ico('printer')}${t('printGo')}</button>
    ${isBambu() ? `<div class="note">${t('bambuWarn')}</div>` : `<p class="muted" style="margin:8px 0">${t('expWarn')}</p>`}
    ${result}
    <h2>${t('export')}</h2><div class="row">
      <button class="btn ${isBambu() ? 'primary' : ''}" data-act="slicer">${ico('external-link')}${t('toSlicer')}</button>
      <button class="btn" data-act="gcode" ${sliced && !isBambu() ? '' : 'disabled'}>${ico('save')}${t('saveGcode')}</button>
      <button class="btn" data-act="usb">${ico('usb')}${t('usb')}</button></div>
    ${sliced ? `<p class="muted" style="margin-top:8px">${t('estimate')}</p>` : ''}
    <h2>${t('filament')}</h2>${field('price', t('price'))}${field('spool', t('spool'))}
    ${atLeast('medium') ? `<button class="btn wide" data-act="compare" data-value="">${ico('scale')}${t('compare')}</button>` : ''}
    ${history.length ? `<h2>${t('history')}</h2>${history.map(h => `<div class="row muted"><span>${esc(h.when)}</span><span>${minutes(h.minutes)} · ${h.grams.toFixed(1)} g</span></div>`).join('')}` : ''}`);
  $$('aside.right .dot[data-color]').forEach(d => d.style.background = d.dataset.color);
  const seg = $('aside.right .seg');
  if (seg) indicator(seg);
}

function sliceSettings(extra = {}) {
  const s = { ...slicer, ...extra };
  return {
    bed: PROFILES[s.profile] || PROFILES['Generic 220'], layer: +s.layer, line: +s.line, walls: Math.round(s.walls), top: Math.round(s.top), bottom: Math.round(s.bottom),
    infill: s.infill / 100, pattern: s.pattern, support: s.support, support_angle: +s.support_angle, support_density: +s.support_density, brim: +s.brim,
    nozzle_temp: Math.round(s.nozzle_temp), bed_temp: Math.round(s.bed_temp), speed: +s.speed, quiet: s.quiet, flush: +s.flush,
    flush_into_infill: s.flush_into_infill, flush_into_object: s.flush_into_object,
  };
}

async function runSlice() {
  const b = $('[data-act="slice"]');
  if (b) { b.classList.add('busy'); b.disabled = true; html(b, `${ico('loader-circle')}${t('slicing')}`); }
  try {
    sliced = await call('slice_scene', { settings: sliceSettings() });
    sliced.width = +slicer.line;
    store.set('history', [{ when: new Date().toLocaleString(language(), { dateStyle: 'short', timeStyle: 'short' }), minutes: sliced.minutes, grams: sliced.material.total.grams }, ...store.get('history', [])].slice(0, 6));
    view.toolpaths(sliced, byType);
    view.frame();
    renderResult();
    $$('aside.right .card').forEach((c, i) => Motion.enter(c, { delay: i * 50 }));
    playLayers();
  } catch { renderResult(); }
}

let playing;
function playLayers() {
  cancelAnimationFrame(playing);
  const start = performance.now(), total = sliced.layers.length;
  const step = now => {
    const n = Math.max(1, Math.ceil(Math.min(1, (now - start) / 1800) * total));
    view.showLayers(n);
    if ($('#layers')) { $('#layers').value = n; $('#layer-label').textContent = `${n} / ${total}`; }
    if (n < total && sliced) playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}

async function compare() {
  const rows = [];
  for (const [name, preset] of Object.entries(PRESETS)) {
    const r = await call('slice_scene', { settings: sliceSettings(preset) });
    rows.push([t(name), `${minutes(r.minutes)} · ${r.material.total.grams.toFixed(1)} g`]);
  }
  // The stored G-code must match what is on screen again.
  if (sliced) await call('slice_scene', { settings: sliceSettings() });
  const d = document.createElement('dialog');
  html(d, `<form method="dialog"><h3>${t('compare')}</h3>${rows.map(([a, b]) => `<div class="row" style="justify-content:space-between;margin:6px 0"><b>${a}</b><span>${b}</span></div>`).join('')}<div class="actions"><button class="btn primary">${t('ok')}</button></div></form>`);
  document.body.append(d);
  d.showModal();
  Motion.spring(d, { from: 'bottom' });
  d.addEventListener('close', () => d.remove());
}

// ---------------------------------------------------------------- print
/** One printer prints straight away; with several the user picks one first. */
async function printNow() {
  const list = await call('printer_list');
  if (!list.length) {
    setTab('printers');
    return toast(t('printNoPrinter'));
  }
  if (!objects.length) return toast(t('printEmpty'), true);
  let printer = list[0];
  if (list.length > 1) {
    const last = store.get('lastPrinter', list[0].id);
    const v = await ask(t('printWhich'), [{ key: 'id', label: t('printers'), value: last, options: list.map(x => [x.id, x.model ? `${x.name} · ${x.model}` : x.name]) }], t('printGo'));
    if (!v) return;
    printer = list.find(x => x.id === v.id);
  }
  store.set('lastPrinter', printer.id);
  // Slice for the bed of the printer that was chosen.
  if (PROFILES[printer.model] && printer.model !== slicer.profile) {
    slicer.profile = printer.model;
    saveSlicer();
    sliced = null;
    view.toolpaths(null);
    if (tab === 'slice') renderSliceSettings();
  }
  if (printer.kind === 'bambu') {
    await call('open_in_slicer');
    return toast(`${printer.name}: ${t('printBambu')}`);
  }
  if (tab !== 'slice') setTab('slice');
  if (!sliced) await runSlice();
  if (!sliced) return;
  await call('printer_send', { id: printer.id, start: true });
  toast(`${printer.name}: ${t('printStarted')}`);
}

// ---------------------------------------------------------------- printers
let printers = [];
let poll;
const lastState = {};

async function renderPrinters() {
  printers = await call('printer_list');
  if (tab !== 'printers') return;
  html($('.page .inner'), `
    <div class="row" style="justify-content:space-between;margin-bottom:8px"><h3>${t('printers')}</h3><button class="btn primary" data-act="printer-add">${ico('plus')}${t('addPrinter')}</button></div>
    <p class="muted" style="margin-bottom:14px">${t('printerHelp')}</p>
    <div class="cards">${printers.map(p => {
      const bambu = p.kind === 'bambu';
      const b = (a, icon, cls = '') => `<button class="btn ${cls}" data-act="printer-do" data-id="${esc(p.id)}" data-value="${a}">${ico(icon)}${t({ quiet: 'quietS', normal: 'normalS', home: 'home' }[a] || a)}</button>`;
      return `<div class="card" data-printer="${esc(p.id)}">
        <div class="row" style="justify-content:space-between"><h3>${esc(p.name)}</h3><button class="btn ghost icon" data-act="printer-remove" data-id="${esc(p.id)}" aria-label="${t('delete')}" title="${t('delete')}">${ico('trash-2')}</button></div>
        <div class="muted">${p.model ? esc(p.model) + ' · ' : ''}${esc(p.host)} · ${bambu ? 'Bambu LAN' : 'Klipper / Moonraker'}</div>
        <div class="status" aria-live="polite"><p class="muted">${t('connecting')}</p></div>
        <div class="row">${b('pause', 'pause')}${b('resume', 'play')}${b('stop', 'square', 'danger')}</div>
        <div class="row" style="margin-top:6px">${b('quiet', 'volume-x')}${b('normal', 'gauge')}${b('sport', 'zap')}${b('ludicrous', 'rocket')}</div>
        <div class="row" style="margin-top:6px">${bambu ? b('light_on', 'lightbulb') + b('light_off', 'lightbulb-off') : b('home', 'house') + b('cooldown', 'snowflake') + b('emergency', 'octagon-alert', 'danger')}</div>
        <div class="row" style="margin-top:6px"><button class="btn" data-act="camera" data-id="${esc(p.id)}">${ico('video')}${t('camera')}</button>
        ${bambu ? '' : `<button class="btn" data-act="upload" data-id="${esc(p.id)}" data-value="false">${ico('upload')}${t('upload')}</button><button class="btn primary" data-act="upload" data-id="${esc(p.id)}" data-value="true">${ico('send')}${t('send')}</button>`}</div>
        <img class="camera" alt="${t('camera')}" hidden />
      </div>`;
    }).join('')}</div>${printers.length ? '' : `<p class="muted">${t('noPrinters')}</p>`}`);
  $$('.page .card').forEach((c, i) => Motion.enter(c, { delay: Math.min(i, 8) * 50 }));
  clearInterval(poll);
  const tick = () => tab === 'printers' && printers.forEach(refreshStatus);
  poll = setInterval(tick, 4000);
  tick();
}

async function refreshStatus(p) {
  const el = () => $(`[data-printer="${CSS.escape(p.id)}"] .status`);
  try {
    const s = await invoke('printer_status', { id: p.id });
    if (!el()) return;
    const pct = +s.progress || 0;
    const temp = v => v == null ? '–' : Math.round(v) + '°';
    html(el(), `<p><b>${esc(s.state === 'connecting' ? t('connecting') : s.state)}</b> ${esc(s.file || '')}</p><div class="progress"><i></i></div>
      <p class="muted">${pct} % ${s.remaining != null ? `· ${minutes(s.remaining)} ${t('remaining')}` : ''} · ${t('nozzle')} ${temp(s.nozzle)} · ${t('bedT')} ${temp(s.bed)}${s.layers ? ` · ${t('layerN')} ${+s.layer}/${+s.layers}` : ''}</p>
      ${Array.isArray(s.ams) ? `<div class="row">${s.ams.flatMap(a => a.tray || []).filter(x => x.tray_color).map(x => `<i class="dot" data-color="#${esc(String(x.tray_color).slice(0, 6))}" title="${esc(x.tray_type)}"></i>`).join('')}</div>` : ''}`);
    $('.progress i', el()).style.width = pct + '%';
    $$('.dot', el()).forEach(d => d.style.background = d.dataset.color);
    const state = String(s.state).toLowerCase();
    if (lastState[p.id] && lastState[p.id] !== state && ['finish', 'complete'].includes(state)) toast(`${p.name}: ${t('printDone')}`);
    lastState[p.id] = state;
  } catch (e) {
    if (el()) html(el(), `<p style="color:var(--danger)">${t('offline')}</p><p class="muted">${esc(e)}</p>`);
  }
}

const cameras = new Map();
function toggleCamera(id) {
  const img = $(`[data-printer="${CSS.escape(id)}"] .camera`);
  if (cameras.has(id)) { clearTimeout(cameras.get(id)); cameras.delete(id); img.hidden = true; return; }
  const next = async () => {
    const el = $(`[data-printer="${CSS.escape(id)}"] .camera`);
    if (!el || tab !== 'printers') return cameras.delete(id);
    try {
      const url = await call('printer_camera', { id });
      el.src = url.startsWith('data:') ? url : url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
      el.hidden = false;
      cameras.set(id, setTimeout(next, 1200));
    } catch { cameras.delete(id); }
  };
  cameras.set(id, 0);
  next();
}

async function addPrinter() {
  const v = await ask(t('addPrinter'), [
    { key: 'name', label: t('name'), value: '' },
    { key: 'kind', label: t('protocol'), value: 'bambu', options: [['bambu', 'Bambu Lab (LAN)'], ['moonraker', 'Klipper / Moonraker (Creality, Anycubic, …)']] },
    { key: 'model', label: t('printerModel'), value: slicer.profile, options: Object.keys(PROFILES).map(k => [k, k]) },
    { key: 'host', label: t('host'), value: '' },
    { key: 'serial', label: `${t('serial')} (Bambu)`, value: '' },
    { key: 'code', label: `${t('code')} (Bambu)`, value: '', type: 'password' },
  ], t('add'));
  if (!v || !v.host.trim()) return;
  await call('printer_save', { printers: [...printers, { ...v, id: crypto.randomUUID(), host: v.host.trim(), serial: v.serial.trim().toUpperCase(), code: v.code.trim(), name: v.name || v.host }] });
  renderPrinters();
}

// ---------------------------------------------------------------- library
let results = null;
let failed = [];
let sourceFilter = 'all';
let searching = false;
// [name, search address (the search word is appended), start page, what it is]
const SITES = [
  ['MakerWorld', 'https://makerworld.com/en/search/models?keyword=', 'https://makerworld.com', 'siteMakerworld'],
  ['Printables', 'https://www.printables.com/search/models?q=', 'https://www.printables.com', 'sitePrintables'],
  ['Thingiverse', 'https://www.thingiverse.com/search?q=', 'https://www.thingiverse.com', 'siteClassic'],
  ['MyMiniFactory', 'https://www.myminifactory.com/search/?query=', 'https://www.myminifactory.com', 'siteFigures'],
  ['Cults3D', 'https://cults3d.com/en/search?q=', 'https://cults3d.com', 'siteDesign'],
  ['Thangs', 'https://thangs.com/search/', 'https://thangs.com', 'siteFinder'],
  ['Yeggi', 'https://www.yeggi.com/q/', 'https://www.yeggi.com', 'siteFinder'],
  ['STLFinder', 'https://www.stlfinder.com/3dmodels/?search=', 'https://www.stlfinder.com', 'siteFinder'],
  ['Creality Cloud', null, 'https://www.crealitycloud.com', 'siteCreality'],
  ['MakerOnline', null, 'https://www.makeronline.com', 'siteAnycubic'],
  ['GrabCAD', 'https://grabcad.com/library?query=', 'https://grabcad.com/library', 'siteTech'],
  ['Sketchfab', 'https://sketchfab.com/search?type=models&q=', 'https://sketchfab.com', 'siteView'],
  ['NIH 3D', null, 'https://3d.nih.gov', 'siteScience'],
  ['Smithsonian 3D', null, 'https://3d.si.edu', 'siteMuseum'],
];
let libraryTab = 'models';
const httpsOnly = u => /^https:\/\//.test(u || '') ? esc(u) : '';

async function renderLibrary() {
  const files = await call('downloads').catch(() => []);
  if (tab !== 'library') return;
  const token = store.get('tvToken', '');
  html($('.page .inner'), `
    <h3 style="margin-bottom:10px">${t('library')}</h3>
    <div class="seg libtabs" role="tablist"><div class="indicator"></div>${[['models', 'tabModels'], ['links', 'tabLinks']].map(([id, label]) => `<button role="tab" data-act="lib-tab" data-value="${id}" aria-selected="${id === libraryTab}">${t(label)}</button>`).join('')}</div>
    <div data-pane="links" ${libraryTab === 'links' ? '' : 'hidden'}>
      <input id="site-q" type="search" placeholder="${t('siteSearch')}" value="${esc(store.get('q', ''))}" aria-label="${t('siteSearch')}" />
      <p class="muted" style="margin:8px 0 12px">${t('noApi')}</p>
      <div class="cards small">${SITES.map(([n, , , about]) => `<button class="card hit" data-act="site" data-value="${n}"><h3>${ico('external-link')} ${n}</h3><div class="muted">${t(about)}</div></button>`).join('')}</div>
    </div>
    <div data-pane="models" ${libraryTab === 'models' ? '' : 'hidden'}>
    <div class="row" style="flex-wrap:nowrap"><input id="q" type="search" placeholder="${t('search')}" value="${esc(store.get('q', ''))}" aria-label="${t('search')}" /><button class="btn primary" data-act="search">${ico('search')}${t('searchAll')}</button></div>
    <div id="hits" style="margin-top:12px">${hitGrid()}</div>
    <div class="row" style="justify-content:space-between;margin-top:20px"><h2 style="margin:0">${t('downloads')}</h2><button class="btn ghost" data-act="refresh">${ico('rotate-cw')}${t('refresh')}</button></div>
    <p class="muted" style="margin-bottom:8px">${t('downloadsHint')}</p>
    <div class="list">${files.map(f => `<button class="item" data-act="import-path" data-value="${esc(f.path)}">${ico('file-box')}<span>${esc(f.name)}</span><small class="muted">${(f.bytes / 1e6).toFixed(1)} MB</small></button>`).join('')}</div>
    <details style="margin-top:14px"><summary class="muted">${t('moreSources')}</summary>
      <p class="muted" style="margin-top:6px">${t('tvHint')}</p><input type="password" id="token" value="${esc(token)}" aria-label="${t('tvToken')}" placeholder="${t('tvToken')}" /></details>
    </div>`);
  indicator($('.libtabs'));
  if (!results && !searching) search();
}

function hitGrid() {
  if (searching) return `<p class="muted">${t('searching')}</p>`;
  if (!results) return '';
  const sources = ['all', ...new Set(results.map(r => r.source))];
  const chips = sources.map(s => `<button class="btn ${s === sourceFilter ? 'on' : ''}" data-act="lib-filter" data-value="${s}">${s === 'all' ? `${t('allSources')} · ${results.length}` : s}</button>`).join('');
  const q = store.get('q', '').trim().toLowerCase();
  const parts = q ? CATALOG.filter(i => i.names[language()].toLowerCase().includes(q)).slice(0, 8) : [];
  return `<div class="row">${chips}</div>
    ${failed.length ? `<p class="muted" style="margin-top:8px">${t('sourceDown')}: ${failed.map(esc).join(', ')}</p>` : ''}
    ${parts.length ? `<h2>${t('catalog')}</h2><div class="row">${parts.map(i => `<button class="btn" data-act="lib-part" data-value="${i.id}">${ico('package-plus')}${esc(i.names[language()])}</button>`).join('')}</div>` : ''}
    <div class="cards small" style="margin-top:12px">${results.map((r, i) => sourceFilter !== 'all' && r.source !== sourceFilter ? '' : `<button class="card hit" data-act="thing" data-value="${i}">
      ${httpsOnly(r.thumb) ? `<img class="thumb" loading="lazy" src="${httpsOnly(r.thumb)}" alt="" />` : `<div class="thumb">${ico('box')}</div>`}
      <h3>${esc(r.name)}</h3><div class="muted"><span class="badge">${esc(r.source)}</span> ${esc(r.author || '')}</div></button>`).join('')}</div>
    ${results.length ? '' : `<p class="muted">${t('noHits')}</p>`}`;
}

function showHits() {
  const el = $('#hits');
  if (!el) return;
  html(el, hitGrid());
  $$('#hits .card').slice(0, 12).forEach((c, i) => Motion.enter(c, { delay: Math.min(i, 8) * 40 }));
}

async function search() {
  const query = $('#q')?.value.trim() ?? '';
  store.set('q', query);
  searching = true;
  showHits();
  try {
    const r = await call('library_search', { token: store.get('tvToken', ''), query });
    [results, failed, sourceFilter] = [r.hits, r.failed, 'all'];
  } catch { results = []; }
  searching = false;
  showHits();
}

async function openHit(index) {
  const hit = results[index];
  const token = store.get('tvToken', '');
  const more = hit.files ? hit : { ...hit, ...await call('library_thing', { token, id: +hit.id }) };
  const files = (more.files || []).filter(f => /\.(stl|3mf)$/i.test(f.name));
  const d = document.createElement('dialog');
  d.className = 'detail';
  html(d, `${httpsOnly(more.thumb) ? `<img src="${httpsOnly(more.thumb)}" alt="" />` : ''}
    <h3>${esc(more.name)}</h3>
    <p class="muted"><span class="badge">${esc(more.source)}</span> ${t('by')} ${esc(more.author || '?')} · ${t('license')}: ${esc(more.license || '?')}</p>
    <p>${esc(more.description || '')}</p>
    <div class="list">${files.map((f, i) => `<button class="item" data-file="${i}">${ico('download')}<span>${esc(f.name)}</span><small class="muted">${f.size ? (f.size / 1e6).toFixed(1) + ' MB' : ''}</small></button>`).join('') || `<p class="muted">${t('noFiles')}</p>`}</div>
    <div class="actions">${httpsOnly(more.page) ? `<button class="btn ghost" data-page>${ico('external-link')}${t('source')}</button>` : ''}<button class="btn" data-close>${t('cancel')}</button></div>`);
  document.body.append(d);
  d.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.close !== undefined) d.close();
    if (b.dataset.page !== undefined) openUrl(more.page);
    if (b.dataset.file !== undefined) {
      const file = files[+b.dataset.file];
      $$('button', d).forEach(x => x.disabled = true);
      b.classList.add('busy');
      try {
        const path = await call('library_download', { token, url: file.url, name: file.name });
        d.close();
        await importPath(path);
      } catch { $$('button', d).forEach(x => x.disabled = false); b.classList.remove('busy'); }
    }
  });
  d.addEventListener('close', () => d.remove());
  d.showModal();
  Motion.spring(d, { from: 'bottom' });
}

// ---------------------------------------------------------------- settings
const SECTIONS = [['look', 'palette'], ['control', 'mouse-pointer-2'], ['work', 'drafting-compass'], ['printing', 'printer'], ['assistant', 'sparkles'], ['about', 'info']];
const ACCENTS = ['teal', 'blue', 'violet', 'orange', 'green', 'rose'];
const RESET_KEYS = ['theme', 'accent', 'calm', 'dims', 'zoomdir', 'input', 'lang', 'snap', 'level', 'slicer', 'drill'];
const SHORTCUTS = [['Ctrl+Z', 'undo'], ['Ctrl+Y', 'redo'], ['Ctrl+D', 'duplicate'], ['Ctrl+C / Ctrl+V', 'copyPaste'], ['Ctrl+A', 'selectAll'], ['Ctrl+S', 'saveProject'], ['Ctrl+K', 'commands'],
  ['G', 'tool-translate'], ['R', 'tool-rotate'], ['S', 'tool-scale'], ['F', 'fit'], ['M', 'measure'], ['B', 'drill'], ['L', 'layflat'], ['Del', 'delete'], ['← → ↑ ↓', 'nudge']];
let section = 'look';

function applyPrefs() {
  const root = document.documentElement;
  root.dataset.accent = localStorage.getItem('accent') || 'teal';
  root.classList.toggle('calm', localStorage.getItem('calm') === '1');
}

async function renderSettings() {
  const [info, version] = await Promise.all([call('mcp_info'), getVersion()]);
  if (tab !== 'settings') return;
  const pref = (key, fallback) => localStorage.getItem(key) || fallback;
  const seg = (act, values, current, names) => `<div class="seg" role="tablist"><div class="indicator"></div>${values.map((v, i) => `<button role="tab" data-act="${act}" data-value="${v}" aria-selected="${v === current}">${esc(names ? names[i] : t(v))}</button>`).join('')}</div>`;
  const row = (title, hint, control, wide) => `<div class="pref ${wide ? 'wide' : ''}"><div><h3>${title}</h3>${hint ? `<p class="muted">${hint}</p>` : ''}</div><div class="control">${control}</div></div>`;
  const toggle = (attrs, on, label) => `<label class="switch solo"><input type="checkbox" ${attrs} ${on ? 'checked' : ''} aria-label="${label}" /></label>`;
  const select = (attrs, values, names, current, label) => `<select ${attrs} aria-label="${label}">${values.map((v, i) => `<option value="${esc(v)}" ${String(v) === String(current) ? 'selected' : ''}>${esc(names[i])}</option>`).join('')}</select>`;
  const number = (key, label) => `<input type="number" min="0" step="any" data-set="${key}" value="${slicer[key]}" aria-label="${label}" />`;
  const pages = {
    look: () => [
      row(t('appearance'), '', seg('theme', ['system', 'light', 'dark'], pref('theme', 'system')), true),
      row(t('accent'), '', `<div class="swatches">${ACCENTS.map(a => `<button class="swatch s-${a}" data-act="accent" data-value="${a}" aria-pressed="${a === pref('accent', 'teal')}" aria-label="${t('c_' + a)}" title="${t('c_' + a)}">${ico('check')}</button>`).join('')}</div>`, true),
      row(t('language'), '', seg('lang', ['system', 'de', 'en', 'tr'], pref('lang', 'system'), [t('system'), 'Deutsch', 'English', 'Türkçe']), true),
      row(t('calm'), t('calmHint'), toggle('data-pref="calm"', pref('calm', '') === '1', t('calm'))),
    ],
    control: () => [
      row(t('inputDev'), t('touchpadHint'), seg('input', ['auto', 'mouse', 'touchpad'], pref('input', 'auto')), true),
      row(t('zoomInvert'), t('zoomInvertHint'), toggle('data-pref="zoomdir"', pref('zoomdir', '') === '1', t('zoomInvert'))),
      row(t('shortcuts'), '', `<dl class="keys">${SHORTCUTS.map(([k, n]) => `<div><dt><kbd>${k}</kbd></dt><dd>${t(n).replace(/\s*\((Strg\+K|Ctrl\+K|[A-Z])\)$/, '')}</dd></div>`).join('')}</dl>`, true),
    ],
    work: () => [
      row(t('levelTitle'), t('lv_' + level + '_hint'), seg('level', ['beginner', 'medium', 'pro'], level, ['beginner', 'medium', 'pro'].map(l => t('lv_' + l))), true),
      row(t('snap'), t('snapHint'), select('data-pref="snap"', [0, 0.1, 0.5, 1, 5], [t('off'), '0,1 mm', '0,5 mm', '1 mm', '5 mm'], store.get('snap', 1), t('snap'))),
      row(t('dimsShow'), t('dimsHint'), toggle('data-pref="dims"', pref('dims', '') !== 'off', t('dimsShow'))),
    ],
    printing: () => [
      row(t('printer'), t('printerHint'), select('data-set="profile"', Object.keys(PROFILES), Object.keys(PROFILES), slicer.profile, t('printer'))),
      row(t('filament'), '', select('data-set="filament"', Object.keys(MATERIALS), Object.keys(MATERIALS), slicer.filament, t('filament'))),
      row(t('price'), '', number('price', t('price'))),
      row(t('spool'), t('spoolHint'), number('spool', t('spool'))),
      row(t('quiet'), t('quietHint'), toggle('data-set="quiet"', slicer.quiet, t('quiet'))),
    ],
    assistant: () => [
      row(t('claudeTitle'), t('claudeHint'), `<code>${esc(info.command.replace(/Bearer \w+/, 'Bearer ••••••••'))}</code><button class="btn primary" data-act="copy-mcp">${ico('copy')}${t('copy')}</button>`, true),
    ],
    about: () => [
      row('Model2Print', `${t('version')} ${esc(version)}`, `<button class="btn" data-act="releases">${ico('external-link')}${t('releases')}</button>`),
      row(t('reset'), t('resetHint'), `<button class="btn danger" data-act="reset-prefs">${ico('rotate-ccw')}${t('reset')}</button>`),
    ],
  };
  const inner = $('.page .inner');
  if (!$('.settings', inner)) {
    html(inner, `<div class="settings"><nav class="sections" role="tablist" aria-label="${t('settings')}"></nav><div class="prefs"></div></div>`);
  }
  html($('.sections', inner), SECTIONS.map(([id, icon]) => `<button role="tab" data-act="section" data-value="${id}" aria-selected="${id === section}" title="${t('s_' + id)}">${ico(icon)}<span>${t('s_' + id)}</span></button>`).join(''));
  html($('.prefs', inner), `<h1>${t('s_' + section)}</h1>${pages[section]().join('')}`);
  $$('.prefs .seg', inner).forEach(indicator);
}

function openSection(next) {
  section = next;
  renderSettings().then(() => Motion.stagger($$('.prefs > *'), el => Motion.enter(el, { distance: 10 })));
}

// ---------------------------------------------------------------- actions
function renderAll() {
  if (tab === 'design') { renderPalette(); renderInspector(); }
  if (tab === 'slice') { renderSliceSettings(); renderResult(); }
  if (tab === 'printers') renderPrinters();
  if (tab === 'library') renderLibrary();
  if (tab === 'settings') renderSettings();
  renderBars();
}

function select(ids) {
  selected = ids;
  view.select(ids);
  renderInspector();
}

let refreshing = Promise.resolve();
function refresh(by) {
  refreshing = refreshing.then(async () => {
    const list = await invoke('view', { known: [...known] });
    list.forEach(o => known.add(o.key));
    objects = list;
    view.sync(list, by === 'claude');
    selected = selected.filter(id => list.some(o => o.id === id));
    view.select(selected);
    if (sliced && by) { sliced = null; view.toolpaths(null); }
    if (tab === 'design') renderInspector();
    if (tab === 'slice') renderResult();
    if (by === 'claude') claudeActive();
  }).catch(e => toast(String(e), true));
  return refreshing;
}

let claudeTimer;
function claudeActive() {
  const pill = $('.pill.claude');
  if (pill.hidden) { pill.hidden = false; Motion.spring(pill, { from: 'bottom' }); view.frame(null, true); }
  clearTimeout(claudeTimer);
  claudeTimer = setTimeout(() => { pill.hidden = true; view.frame(null, true); }, 2500);
}

async function importPath(path) {
  const r = await call('import_model', { path, step: gesture });
  setTab('design');
  await refresh();
  await settle([r.id]);
  select([r.id]);
  view.frame();
}

const DEFAULTS = {
  box: { size: [20, 20, 20] }, roundbox: { size: [30, 20, 10], radius: 3 }, cylinder: { size: [20, 20, 20] }, sphere: { size: [20, 20, 20] }, cone: { size: [20, 20, 25] },
  pyramid: { size: [20, 20, 20], segments: 4 }, prism: { size: [20, 23.09, 15], segments: 6 }, tube: { size: [20, 20, 20], radius: 2 }, torus: { size: [30, 30, 6], radius: 6 }, wedge: { size: [20, 20, 15] },
  star: { size: [30, 30, 5], count: 5 }, heart: { size: [30, 28, 6] }, gear: { size: [40, 40, 6], count: 18, radius: 5 }, thread: { size: [10, 10, 20], radius: 1.5 }, spring: { size: [20, 20, 30], radius: 2.5, count: 6 },
  extrude: { size: [30, 30, 8], points: [[0, 0], [30, 0], [30, 8], [8, 8], [8, 30], [0, 30]] }, revolve: { size: [30, 30, 30], points: [[0, 0], [12, 0], [6, 14], [15, 30], [0, 30]] },
};
const COLORS = ['#4f8a8b', '#e0a458', '#7a86c8', '#c8667a', '#7fa66a', '#b07ac2'];

async function addShape(shape) {
  if (shape === 'text') return addText();
  const r = await op('add', { shape, ...DEFAULTS[shape], name: `${t(shape)} ${objects.filter(o => o.shape === shape).length + 1}`, color: COLORS[objects.length % COLORS.length] });
  await refresh();
  await settle([r.id]);
  select([r.id]);
}

let font;
async function loadFont() {
  if (!font) font = new Font(new TTFLoader().parse(await call('font_bytes')));
  return font;
}
async function textSoup(text, height, depth) {
  const geometry = new ExtrudeGeometry((await loadFont()).generateShapes(text, height), { depth, bevelEnabled: false, curveSegments: 5 });
  const soup = [...(geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position').array];
  geometry.dispose();
  return soup;
}
async function addText() {
  const v = await ask(t('text'), [{ key: 'text', label: t('textValue'), value: 'Model2Print' }, { key: 'height', label: t('textHeight'), value: 10, type: 'number', min: 1 }, { key: 'depth', label: t('depth'), value: 3, type: 'number', min: 0.2 }], t('add'));
  if (!v?.text.trim()) return;
  const r = await call('add_mesh', { name: v.text, soup: await textSoup(v.text, +v.height, +v.depth), step: gesture });
  await refresh();
  await settle([r.id]);
  select([r.id]);
  view.frame();
}

async function nameTags() {
  const v = await ask(t('nametag'), [{ key: 'names', label: t('namesPerLine'), value: 'Emre\nAlex', area: true }], t('add'));
  const names = v?.names.split('\n').map(x => x.trim()).filter(Boolean).slice(0, 20);
  if (!names?.length) return;
  for (const [i, name] of names.entries()) {
    const soup = await textSoup(name, 9, 1.6);
    const xs = soup.filter((_, k) => k % 3 === 0), ys = soup.filter((_, k) => k % 3 === 1);
    const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    const y = i * 22;
    await op('add', { shape: 'roundbox', size: [w + 14, 18, 3], radius: 4, position: [0, y, 1.5], name, group: 900 + i });
    const r = await call('add_mesh', { name: `${name} ${t('text')}`, soup, step: gesture });
    await op('update', { id: r.id, position: [0, y, 3.8], color: '#f2f2f2' });
    void h;
  }
  await refresh();
  view.frame();
}

async function addHardware(kind) {
  const magnet = kind === 'magnet';
  const v = await ask(t(kind), [{ key: 'size', label: t('size'), value: magnet ? '6x2' : 'M3', options: Object.keys(magnet ? MAGNETS : SCREWS).map(k => [k, magnet ? k + ' mm' : k]) }], t('add'));
  if (!v) return;
  const ids = [];
  for (const part of hardware(kind, v.size)) ids.push((await op('add', part)).id);
  await refresh();
  select(ids);
}

async function addTemplate(name) {
  const group = Math.max(0, ...objects.map(o => o.group)) + 1;
  const before = new Set(objects.map(o => o.id));
  await TEMPLATES[name](op, group);
  await refresh();
  await settle(objects.filter(o => !before.has(o.id)).map(o => o.id));
  view.frame();
}

async function exportFile(extensions, name) {
  const path = await saveDialog({ defaultPath: name, filters: extensions.map(e => ({ name: e.toUpperCase(), extensions: [e] })) });
  if (!path) return;
  await call('export_file', { path });
  toast(t('saved'));
}

async function usb() {
  const drives = await call('drives');
  if (!drives.length) return toast(t('noUsb'), true);
  const formats = [['3mf', '3MF'], ['stl', 'STL'], ...(sliced && !isBambu() ? [['gcode', 'G-Code']] : [])];
  const v = await ask(t('usb'), [
    { key: 'drive', label: 'USB', value: drives[0].path, options: drives.map(d => [d.path, `${d.path} ${d.name} (${(d.free / 1e9).toFixed(1)} GB)`]) },
    { key: 'format', label: t('export'), value: formats.at(-1)[0], options: formats },
  ]);
  if (v) toast(await call('export_to_drive', v));
}

function download(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
}
async function shareCard() {
  const info = await call('model_info');
  const img = new Image();
  img.src = view.screenshot();
  await img.decode();
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 900;
  const g = c.getContext('2d');
  g.fillStyle = '#101416'; g.fillRect(0, 0, 1200, 900);
  const k = Math.max(1200 / img.width, 740 / img.height);
  g.save(); g.beginPath(); g.rect(0, 0, 1200, 740); g.clip();
  g.drawImage(img, (1200 - img.width * k) / 2, (740 - img.height * k) / 2, img.width * k, img.height * k); g.restore();
  g.fillStyle = '#e9eef0'; g.font = '700 46px Segoe UI, sans-serif'; g.fillText('Model2Print', 48, 812);
  g.fillStyle = '#8d9aa2'; g.font = '28px Segoe UI, sans-serif';
  g.fillText(`${info.size.map(v => v.toFixed(1)).join(' × ')} mm · ${(info.volume / 1000).toFixed(1)} cm³${sliced ? ` · ${minutes(sliced.minutes)} · ${sliced.material.total.grams.toFixed(1)} g` : ''}`, 48, 860);
  download(c.toDataURL('image/png'), 'model2print-card.png');
}

function toggle(name) {
  toggles[name] = !toggles[name];
  const on = toggles[name];
  if (name === 'measure') { view.measure(on); if (!on) readout(null); }
  if (name === 'overhang') view.overhang(on);
  if (name === 'wireframe') view.wireframe(on);
  if (name === 'section') view.section(on ? Math.ceil(view.height() / 2) : null);
  if (name === 'explode') view.explode(on);
  if (name === 'turntable') view.turntable(on);
  renderBars();
}

const need = (n = 1) => {
  if (selected.length >= n) return true;
  toast(t(n > 1 ? 'selectTwo' : 'selectFirst'), true);
  return false;
};
const each = async (fn) => { for (const id of [...selected]) await fn(objects.find(o => o.id === id)); };
const after = async promise => { await promise; await refresh(); };

async function history(name) {
  try { await invoke('op', { name, args: {} }); } catch { return toast(t(name === 'undo' ? 'noUndo' : 'noRedo')); }
  await refresh();
  if (sliced) { sliced = null; view.toolpaths(null); if (tab === 'slice') renderResult(); }
}

const ACTIONS = {
  ...TOOLS,
  level: v => { level = v; store.set('level', v); if (tab === 'settings') return renderSettings(); for (const k of ['section', 'overhang', 'wireframe', 'explode']) if (!atLeast('pro') && toggles[k]) toggle(k); if (!atLeast('medium') && toggles.measure) toggle('measure'); renderAll(); $$('aside.left .tile').forEach((el, i) => Motion.enter(el, { delay: Math.min(i, 8) * 30 })); },
  catalog, shape: addShape, hardware: addHardware, template: addTemplate, nametags: nameTags,
  pick: (v, el, e) => { const id = +v; select(e.shiftKey ? (selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]) : [id]); },
  undo: () => history('undo'), redo: () => history('redo'),
  delete: () => need() && after(each(o => op('delete', { id: o.id }))),
  duplicate: () => need() && after((async () => { const ids = []; await each(async o => ids.push((await op('duplicate', { id: o.id })).id)); selected = ids; })()),
  drop: () => need() && after(op('drop', { ids: selected })),
  merge: () => need() && after(op('merge', { ids: selected }).then(r => { selected = [r.id]; })),
  lock: () => need() && after(each(o => op('update', { id: o.id, locked: !o.locked }))),
  hide: () => need() && after(each(o => op('update', { id: o.id, hidden: !o.hidden }))),
  mirror: async () => {
    if (!need()) return;
    const v = await ask(t('mirror'), [{ key: 'axis', label: 'X / Y / Z', value: '0', options: [['0', 'X'], ['1', 'Y'], ['2', 'Z']] }]);
    if (v) after(each(o => op('update', { id: o.id, mirror: o.mirror.map((m, i) => i === +v.axis ? !m : m) })));
  },
  align: async () => {
    if (!need(2)) return;
    const v = await ask(t('align'), [{ key: 'axis', label: 'X / Y / Z', value: '0', options: [['0', 'X'], ['1', 'Y'], ['2', 'Z']] }, { key: 'mode', label: t('align'), value: 'center', options: [['min', 'Min'], ['center', 'Center'], ['max', 'Max']] }]);
    if (v) after(op('align', { ids: selected, axis: +v.axis, mode: v.mode }));
  },
  array: async () => {
    if (!need()) return;
    const o = objects.find(x => x.id === selected[0]);
    const v = await ask(t('array'), [{ key: 'count', label: t('number'), value: 3, type: 'number', min: 2 }, { key: 'step', label: t('distance'), value: +(o.size[0] + 5).toFixed(2), type: 'number' }]);
    if (v) after(op('array', { id: o.id, count: +v.count, step: [+v.step, 0, 0] }));
  },
  circular: async () => {
    if (!need()) return;
    const v = await ask(t('circle'), [{ key: 'count', label: t('number'), value: 6, type: 'number', min: 2 }]);
    if (v) after(op('array', { id: selected[0], count: +v.count, mode: 'circle' }));
  },
  split: async () => {
    if (!need()) return;
    const o = objects.find(x => x.id === selected[0]);
    const v = await ask(t('split'), [{ key: 'z', label: t('height'), value: +o.position[2].toFixed(2), type: 'number' }]);
    if (v) after(op('split', { id: o.id, z: +v.z }));
  },
  simplify: async () => {
    const v = await ask(t('simplify'), [{ key: 'keep', label: t('keep'), value: 50, type: 'number', min: 1 }]);
    if (!v) return;
    const r = await op('simplify', { id: selected[0], keep: Math.min(100, +v.keep) / 100 });
    toast(`${t('trianglesN')}: ${r.before} → ${r.after}`);
    refresh();
  },
  info: async () => { const i = await call('model_info'); readout(`${i.size.map(v => v.toFixed(2)).join(' × ')} mm · ${(i.volume / 1000).toFixed(2)} cm³ · ${i.triangles} ${t('trianglesN')}`); setTimeout(() => readout(null), 6000); },
  clear: () => after(op('clear')),
  arrange: () => after(op('arrange', { width: (PROFILES[slicer.profile] || [220])[0] - 10 })),
  'tool-translate': () => setTool('translate'), 'tool-rotate': () => setTool('rotate'), 'tool-scale': () => setTool('scale'),
  measure: () => toggle('measure'), section: () => toggle('section'), overhang: () => toggle('overhang'), wireframe: () => toggle('wireframe'), explode: () => toggle('explode'), turntable: () => toggle('turntable'),
  fit: () => view.frame(), home: () => view.home(), 'view-top': () => view.top(),
  shot: () => download(view.screenshot(), 'model2print.png'), card: shareCard,
  import: async () => { const path = await openDialog({ filters: [{ name: 'STL / 3MF / Model2Print', extensions: ['stl', '3mf', 'm2p'] }] }); if (!path) return; if (path.toLowerCase().endsWith('.m2p')) { await call('open_project', { path }); setTab('design'); refresh(); } else importPath(path); },
  'import-path': importPath,
  export: () => exportFile(['3mf', 'stl', 'm2p'], 'model.3mf'),
  commands: () => palette(),
  preset: v => { Object.assign(slicer, PRESETS[v]); saveSlicer(); renderSliceSettings(); toast(t(v)); },
  preview: v => { byType = v === '1'; view.toolpaths(sliced, byType); renderResult(); },
  section: openSection,
  accent: v => { localStorage.setItem('accent', v); applyPrefs(); view.theme(); view.select(selected); $$('.swatch').forEach(b => b.setAttribute('aria-pressed', b.dataset.value === v)); },
  lang: v => { localStorage.setItem('lang', v); sessionStorage.setItem('tab', 'settings'); sessionStorage.setItem('section', section); shellRestart(); },
  releases: () => openUrl('https://github.com/Emre1001/Model2Print/releases'),
  'reset-prefs': async () => {
    if (!await ask(t('resetAsk'), [], t('reset'))) return;
    RESET_KEYS.forEach(k => localStorage.removeItem(k));
    sessionStorage.setItem('tab', 'settings');
    shellRestart();
  },
  slice: runSlice, print: printNow, compare, play: playLayers,
  gcode: () => exportFile(['gcode'], 'model.gcode'),
  usb,
  slicer: async () => toast(await call('open_in_slicer')),
  'printer-add': addPrinter,
  'printer-remove': async (v, el) => { await call('printer_save', { printers: printers.filter(p => p.id !== el.dataset.id) }); renderPrinters(); },
  'printer-do': async (action, el) => {
    if (['stop', 'emergency'].includes(action) && !await ask(t('stopAsk'), [], t(action))) return;
    await call('printer_action', { id: el.dataset.id, action });
    toast(t('sent'));
  },
  camera: (v, el) => toggleCamera(el.dataset.id),
  upload: async (start, el) => { await call('printer_send', { id: el.dataset.id, start: start === 'true' }); toast(t('sent')); },
  search, thing: v => openHit(+v), refresh: renderLibrary,
  'lib-filter': v => { sourceFilter = v; showHits(); },
  'lib-part': v => { setTab('design'); addPart(CATALOG.find(i => i.id === v)); },
  site: name => {
    const q = $('#site-q').value.trim();
    const [, find, home] = SITES.find(s => s[0] === name);
    openUrl(q && find ? find + encodeURIComponent(q) : home);
  },
  'lib-tab': v => {
    libraryTab = v;
    $$('.libtabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.value === v));
    indicator($('.libtabs'));
    $$('.page [data-pane]').forEach(el => { el.hidden = el.dataset.pane !== v; if (!el.hidden) Motion.enter(el, { from: v === 'links' ? 'end' : 'start' }); });
  },
  theme: (v, el) => { const r = el.getBoundingClientRect(); $$('button', el.parentElement).forEach(b => b.setAttribute('aria-selected', b === el)); indicator(el.parentElement); applyTheme(v, { x: r.left + r.width / 2, y: r.top + r.height / 2 }); },
  input: (v, el) => { localStorage.setItem('input', v); $$('button', el.parentElement).forEach(b => b.setAttribute('aria-selected', b === el)); indicator(el.parentElement); },
  'copy-mcp': async () => { await navigator.clipboard.writeText((await call('mcp_info')).command); toast(t('copied')); },
};

function setTool(mode) {
  tool = mode;
  view.setMode(mode);
  renderBars();
}

function palette() {
  const entries = [
    ...TABS.map(([id]) => [t(id), () => setTab(id)]),
    ...CATALOG.map(i => [`${t('catalog')}: ${i.names[language()]}`, () => { setTab('design'); addPart(i); }]),
    ...Object.values(PALETTE).flat().concat(['gear', 'thread', 'spring']).map(s => [`${t('add')}: ${t(s)}`, () => { setTab('design'); addShape(s); }]),
    ...Object.keys(TEMPLATES).map(s => [`${t('templates')}: ${t(s)}`, () => { setTab('design'); addTemplate(s); }]),
    ['3DBenchy', () => { setTab('design'); addBenchy(); }],
    ...['edges', 'drill', 'layflat', 'orient', 'center', 'stack', 'fill', 'percent', 'rainbow', 'round'].map(a => [t(a), () => { setTab('design'); ACTIONS[a](); }]),
    ...['undo', 'redo', 'delete', 'duplicate', 'drop', 'merge', 'arrange', 'import', 'export', 'fit', 'slice', 'print'].map(a => [t(a === 'slice' ? 'run' : a === 'print' ? 'printGo' : a), () => ACTIONS[a]()]),
  ];
  const d = document.createElement('dialog');
  html(d, `<input type="search" placeholder="${t('search')}" aria-label="${t('search')}" /><div class="list" style="margin-top:10px;max-height:50vh;overflow:auto"></div>`);
  document.body.append(d);
  const input = $('input', d), list = $('.list', d);
  let shown = [];
  const draw = () => {
    shown = entries.filter(([n]) => n.toLowerCase().includes(input.value.toLowerCase())).slice(0, 40);
    html(list, shown.map(([n], i) => `<button class="item ${i ? '' : 'on'}" data-n="${i}"><span>${esc(n)}</span></button>`).join(''));
  };
  const run = i => { d.close(); shown[i]?.[1](); };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') run(0); });
  list.addEventListener('click', e => { const b = e.target.closest('[data-n]'); if (b) run(+b.dataset.n); });
  d.addEventListener('close', () => d.remove());
  d.showModal();
  Motion.spring(d, { from: 'top' });
  draw();
}

function radialMenu(x, y) {
  $('.menu')?.remove();
  const items = [['duplicate', 'copy'], ['delete', 'trash-2'], ['drop', 'arrow-down-to-line'], ['fit', 'maximize'], ['undo', 'undo-2'], ['redo', 'redo-2'], ['merge', 'group'], ['commands', 'search']];
  const m = document.createElement('div');
  m.className = 'menu';
  html(m, items.map(([a, i]) => toolButton(a, i, t(a))).join(''));
  document.body.append(m);
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + 'px';
  Motion.spring(m, { from: 'bottom', distance: 10 });
}

function saveSlicer() {
  store.set('slicer', slicer);
  view.setBed(PROFILES[slicer.profile] || PROFILES['Generic 220']);
}

// ---------------------------------------------------------------- events
function wire() {
  document.addEventListener('click', e => {
    const tabButton = e.target.closest('[data-tab]');
    if (tabButton) return setTab(tabButton.dataset.tab);
    const el = e.target.closest('[data-act]');
    if (!e.target.closest('.menu') || el) $('.menu')?.remove();
    if (el && !el.disabled) Promise.resolve(ACTIONS[el.dataset.act]?.(el.dataset.value, el, e)).catch(() => {});
  });
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.id === 'snap') { store.set('snap', +el.value); view.setSnap(+el.value); }
    if (el.dataset.pref === 'snap') { store.set('snap', +el.value); view.setSnap(+el.value); }
    if (el.dataset.pref === 'calm' || el.dataset.pref === 'zoomdir') { localStorage.setItem(el.dataset.pref, el.checked ? '1' : ''); applyPrefs(); }
    if (el.dataset.pref === 'dims') { localStorage.setItem('dims', el.checked ? '' : 'off'); view.select(selected); }
    if (el.id === 'token') store.set('tvToken', el.value.trim());
    if (el.dataset.set) {
      slicer[el.dataset.set] = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? +el.value : el.value;
      if (el.dataset.set === 'filament') [slicer.nozzle_temp, slicer.bed_temp, slicer.speed] = MATERIALS[el.value];
      saveSlicer();
      sliced = null;
      view.toolpaths(null);
      if (['profile', 'filament'].includes(el.dataset.set)) renderSliceSettings();
      renderResult();
    }
    if (el.dataset.drill) setDrill(el.dataset.drill, el.type === 'checkbox' ? el.checked : Math.max(0, +el.value));
    if (el.dataset.bore !== undefined && +el.value > 0) {
      const o = objects.find(x => x.id === selected[0]);
      after(op('update', { id: o.id, drills: o.drills.map((d, i) => (i === +el.dataset.bore ? { ...d, diameter: +el.value, head_diameter: 0 } : d)) })).catch(() => renderInspector());
    }
    const prop = el.dataset.prop;
    if (prop) {
      const o = objects.find(x => x.id === selected[0]);
      if (!o) return;
      let value = el.type === 'checkbox' ? el.checked : el.value;
      if (el.dataset.index !== undefined) { value = [...o[prop]]; value[+el.dataset.index] = +el.value; }
      else if (prop === 'points') value = el.value.split('\n').map(l => l.split(/[,; ]+/).filter(Boolean).map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite));
      else if (el.type === 'number') value = +value;
      after(op('update', { id: o.id, [prop]: value })).catch(() => renderInspector());
    }
  });
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.id === 'section') view.section(+el.value);
    if (el.id === 'layers') { cancelAnimationFrame(playing); view.showLayers(+el.value); $('#layer-label').textContent = `${el.value} / ${el.max}`; }
    if (el.dataset.set === 'infill') $('#infill-label').textContent = el.value + ' %';
    if (el.id === 'q') store.set('q', el.value);
  });
  // The menu opens on a right click only. Dragging with the right button moves the view.
  let rightDown = null;
  document.addEventListener('contextmenu', e => { if (e.target.tagName === 'CANVAS') e.preventDefault(); });
  document.addEventListener('pointerdown', e => { rightDown = e.button === 2 && e.target.tagName === 'CANVAS' ? { x: e.clientX, y: e.clientY, moved: false } : null; }, true);
  document.addEventListener('pointermove', e => { if (rightDown && Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) > 5) rightDown.moved = true; }, true);
  document.addEventListener('pointerup', e => {
    if (e.button === 2 && rightDown && !rightDown.moved) radialMenu(e.clientX, e.clientY);
    rightDown = null;
  }, true);
  document.addEventListener('keydown', e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'k') { e.preventDefault(); return palette(); }
    if (e.key === 'Enter' && e.target.id === 'q') return search();
    if (e.key === 'Escape') $('.menu')?.remove();
    // Undo works even while a field has the focus, unless there is half-typed text to take back there.
    const editing = e.target.tagName === 'TEXTAREA' || (/^(text|number|search|password)$/.test(e.target.type) && e.target.value !== e.target.defaultValue);
    if (mod && (key === 'z' || key === 'y') && !$('dialog[open]') && !editing && (tab === 'design' || tab === 'slice') && innerWidth > 760) {
      e.preventDefault();
      if (typing) e.target.blur();
      return history(key === 'y' || e.shiftKey ? 'redo' : 'undo');
    }
    if (typing || $('dialog[open]')) return;
    if (mod && key === 's') { e.preventDefault(); return exportFile(['m2p'], 'project.m2p'); }
    if (tab !== 'design' || innerWidth <= 760) return;
    if (mod && key === 'd') { e.preventDefault(); return ACTIONS.duplicate(); }
    if (mod && key === 'c') { clipboard = [...selected]; return; }
    if (mod && key === 'v') { selected = clipboard.filter(id => objects.some(o => o.id === id)); return selected.length && ACTIONS.duplicate(); }
    if (mod && key === 'a') { e.preventDefault(); return select(objects.map(o => o.id)); }
    if (mod) return;
    if (key === 'b') return ACTIONS.drill();
    if (key === 'l') return ACTIONS.layflat();
    if (key === 'escape' && faceTool) return setFaceTool(null);
    const shortcut = { delete: 'delete', backspace: 'delete', g: 'tool-translate', r: 'tool-rotate', s: 'tool-scale', f: 'fit', m: 'measure' }[key];
    if (shortcut) return ACTIONS[shortcut]();
    if (key === 'escape') return select([]);
    const nudge = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, 1], arrowdown: [0, -1] }[key];
    if (nudge && selected.length) {
      e.preventDefault();
      const step = (store.get('snap', 1) || 1) * (e.shiftKey ? 10 : 1);
      after(each(o => op('update', { id: o.id, position: [o.position[0] + nudge[0] * step, o.position[1] + nudge[1] * step, o.position[2]] })));
    }
  });
  addEventListener('resize', () => $$('header nav, .seg').forEach(indicator));
}

function shellRestart() {
  location.reload();
}

applyPrefs();
shell();
wire();
view.setSnap(store.get('snap', 1));
renderAll();
indicator($('header nav'));
if (sessionStorage.getItem('tab')) {
  section = sessionStorage.getItem('section') || 'look';
  setTab(sessionStorage.getItem('tab'));
  sessionStorage.clear();
}
refresh().then(() => view.frame());
listen('scene', e => refresh(e.payload));
$$('header, aside, .bar').forEach((el, i) => Motion.enter(el, { from: i ? 'bottom' : 'top', delay: i * 50 }));
