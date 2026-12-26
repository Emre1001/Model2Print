// The parts catalogue. Every entry is built from ordinary shapes, so it stays editable and measurable.
import { SCREWS, MAGNETS, hardware } from './templates.js';

const L = (de, en, tr) => ({ de, en, tr });
const range = n => [...Array(n).keys()];
const ring = (n, radius, start = 90) => range(n).map(i => {
  const a = (start + i * 360 / n) * Math.PI / 180;
  const r = radius(i);
  return [r * Math.cos(a), r * Math.sin(a)];
});
const curve = (n, fn) => range(n).map(i => fn(i / n * 2 * Math.PI));

export const CATEGORIES = {
  outline: L('2D-Formen', '2D shapes', '2B şekiller'),
  fasteners: L('Schrauben & Muttern', 'Screws & nuts', 'Vida ve somun'),
  holes: L('Passlöcher', 'Fitted holes', 'Geçme delikleri'),
  profiles: L('Profile', 'Profiles', 'Profiller'),
  gears: L('Zahnräder', 'Gears', 'Dişliler'),
  springs: L('Federn', 'Springs', 'Yaylar'),
  boxes: L('Dosen & Boxen', 'Boxes & bins', 'Kutular'),
  home: L('Haushalt & Werkstatt', 'Home & workshop', 'Ev ve atölye'),
  spacers: L('Distanzstücke', 'Spacers', 'Ara parçaları'),
};

const items = [];
const add = (category, id, names, parts) => items.push({ category, id, names, parts });
const outline = (id, names, points, w = 30, d = 30, h = 5) => add('outline', id, names, () => [{ shape: 'extrude', size: [w, d, h], points }]);

for (const n of [3, 5, 6, 7, 8, 9, 10, 12]) outline(`poly${n}`, L(`${n}-Eck`, `${n}-gon`, `${n}-gen`), ring(n, () => 1));
for (const n of [3, 4, 5, 6, 8, 10, 12, 16]) outline(`star${n}`, L(`Stern ${n} Zacken`, `Star, ${n} points`, `${n} uçlu yıldız`), ring(n * 2, i => (i % 2 ? (n < 5 ? 0.35 : 0.5) : 1)));
for (const n of [5, 6, 8, 12]) outline(`flower${n}`, L(`Blume ${n} Blätter`, `Flower, ${n} petals`, `${n} yapraklı çiçek`), curve(120, t => { const r = 1 + 0.3 * Math.cos(n * t); return [r * Math.cos(t), r * Math.sin(t)]; }));
outline('ellipse', L('Ellipse', 'Ellipse', 'Elips'), curve(64, t => [Math.cos(t), Math.sin(t)]), 40, 24);
outline('capsule', L('Langloch', 'Slot', 'Oval yuva'), curve(48, t => [Math.cos(t) + (Math.cos(t) >= 0 ? 1.6 : -1.6), Math.sin(t)]), 40, 14);
outline('squircle', L('Superellipse', 'Squircle', 'Süperelips'), curve(72, t => [Math.sign(Math.cos(t)) * Math.abs(Math.cos(t)) ** 0.5, Math.sign(Math.sin(t)) * Math.abs(Math.sin(t)) ** 0.5]));
outline('arrow', L('Pfeil', 'Arrow', 'Ok'), [[0, 3], [10, 3], [10, 0], [18, 6], [10, 12], [10, 9], [0, 9]], 36, 24);
outline('arrow2', L('Doppelpfeil', 'Double arrow', 'Çift ok'), [[0, 6], [8, 0], [8, 3], [16, 3], [16, 0], [24, 6], [16, 12], [16, 9], [8, 9], [8, 12]], 48, 24);
outline('chevron', L('Winkelpfeil', 'Chevron', 'Köşeli ok'), [[0, 0], [8, 0], [16, 10], [8, 20], [0, 20], [8, 10]], 24, 30);
outline('plus', L('Kreuz', 'Plus', 'Artı'), [[1, 0], [2, 0], [2, 1], [3, 1], [3, 2], [2, 2], [2, 3], [1, 3], [1, 2], [0, 2], [0, 1], [1, 1]]);
outline('bolt-sign', L('Blitz', 'Lightning', 'Şimşek'), [[5, 0], [6, 9], [2, 9], [8, 22], [7, 13], [11, 13]], 20, 36);
outline('drop', L('Tropfen', 'Drop', 'Damla'), [...range(33).map(i => { const a = (150 + i * 7.5) * Math.PI / 180; return [Math.cos(a), Math.sin(a)]; }), [0, 2]], 24, 34);
outline('moon', L('Mond', 'Moon', 'Ay'), [...range(33).map(i => { const a = (60 + i * 7.5) * Math.PI / 180; return [Math.cos(a), Math.sin(a)]; }), ...range(17).map(i => { const a = (270 - i * 11.25) * Math.PI / 180; return [0.5 + 0.866 * Math.cos(a), 0.866 * Math.sin(a)]; }).slice(1, -1)]);
outline('house', L('Haus', 'House', 'Ev'), [[0, 0], [20, 0], [20, 12], [10, 21], [0, 12]]);
outline('shield', L('Schild', 'Shield', 'Kalkan'), [[0, 14], [0, 24], [20, 24], [20, 14], [17, 6], [10, 0], [3, 6]], 30, 36);
outline('diamond', L('Raute', 'Diamond', 'Baklava'), [[0, -1], [1, 0], [0, 1], [-1, 0]], 24, 36);
outline('trapezoid', L('Trapez', 'Trapezoid', 'Yamuk'), [[0, 0], [30, 0], [22, 16], [8, 16]], 40, 20);
outline('parallelogram', L('Parallelogramm', 'Parallelogram', 'Paralelkenar'), [[0, 0], [24, 0], [32, 16], [8, 16]], 40, 20);

// Printable screws, nuts and washers.
for (const [size, [clear, head, headH, , nut, nutH]] of Object.entries(SCREWS)) {
  const d = parseFloat(size.slice(1));
  const pitch = { 2: 0.4, 2.5: 0.45, 3: 0.5, 4: 0.7, 5: 0.8, 6: 1, 8: 1.25 }[d];
  for (const length of [8, 16, 30]) {
    add('fasteners', `screw-${size}-${length}`, L(`Schraube ${size}×${length}`, `Screw ${size}×${length}`, `Vida ${size}×${length}`), () => [
      { shape: 'prism', segments: 6, size: [head, head * 1.1547, headH], position: [0, 0, headH / 2] },
      { shape: 'thread', size: [d, d, length], radius: pitch, position: [0, 0, headH + length / 2 - 0.05] },
    ]);
  }
  add('fasteners', `hexnut-${size}`, L(`Mutter ${size}`, `Nut ${size}`, `Somun ${size}`), group => [
    { shape: 'prism', segments: 6, size: [nut, nut * 1.1547, nutH], group },
    { shape: 'thread', size: [d + 0.3, d + 0.3, nutH * 3], radius: pitch, hole: true, group, position: [0, 0, nutH / 2] },
  ]);
  add('fasteners', `washer-${size}`, L(`Scheibe ${size}`, `Washer ${size}`, `Pul ${size}`), () => [{ shape: 'tube', size: [d * 2, d * 2, Math.max(0.6, d / 5)], radius: (d * 2 - clear) / 2 }]);
  for (const [kind, de, en, tr] of [['clearance', 'Durchgangsloch', 'Clearance hole', 'Geçiş deliği'], ['counterbore', 'Senkung', 'Counterbore', 'Havşa'], ['insert', 'Einschmelzloch', 'Insert hole', 'Gömme somun deliği'], ['nut', 'Muttertasche', 'Nut trap', 'Somun yuvası']]) {
    add('holes', `${kind}-${size}`, L(`${de} ${size}`, `${en} ${size}`, `${tr} ${size}`), () => hardware(kind, size));
  }
}
for (const size of Object.keys(MAGNETS)) add('holes', `magnet-${size}`, L(`Magnettasche ${size}`, `Magnet seat ${size}`, `Mıknatıs yuvası ${size}`), () => hardware('magnet', size));
for (const [code, outer, inner, width] of [['608', 22, 8, 7], ['623', 10, 3, 4], ['624', 13, 4, 5], ['625', 16, 5, 5], ['626', 19, 6, 6], ['688', 16, 8, 5], ['6000', 26, 10, 8], ['6200', 30, 10, 9]]) {
  add('holes', `bearing-${code}`, L(`Lagersitz ${code}`, `Bearing seat ${code}`, `Rulman yuvası ${code}`), () => [{ shape: 'cylinder', size: [outer + 0.15, outer + 0.15, width], hole: true, name: `${code} (${inner} mm)` }]);
}

// Extruded construction profiles.
const PROFILE = {
  l: [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]],
  u: [[0, 0], [10, 0], [10, 10], [8, 10], [8, 2], [2, 2], [2, 10], [0, 10]],
  t: [[4, 0], [6, 0], [6, 8], [10, 8], [10, 10], [0, 10], [0, 8], [4, 8]],
  h: [[0, 0], [2, 0], [2, 4], [8, 4], [8, 0], [10, 0], [10, 10], [8, 10], [8, 6], [2, 6], [2, 10], [0, 10]],
  z: [[4, 0], [10, 0], [10, 2], [6, 2], [6, 10], [0, 10], [0, 8], [4, 8]],
};
for (const [key, points] of Object.entries(PROFILE)) {
  for (const s of [10, 20, 30, 40]) add('profiles', `${key}${s}`, L(`${key.toUpperCase()}-Profil ${s}`, `${key.toUpperCase()} profile ${s}`, `${key.toUpperCase()} profil ${s}`), () => [{ shape: 'extrude', size: [s, s, 80], points }]);
}

// Spur gears by module: outer diameter = (teeth + 2) × module.
for (const module of [1, 1.5, 2]) {
  for (const teeth of [12, 16, 20, 24, 32, 40]) {
    const d = (teeth + 2) * module;
    add('gears', `gear-${module}-${teeth}`, L(`Modul ${module}, ${teeth} Zähne`, `Module ${module}, ${teeth} teeth`, `Modül ${module}, ${teeth} diş`), () => [{ shape: 'gear', size: [d, d, 6], count: teeth, radius: 5 }]);
  }
}

for (const [d, h, wire, turns] of [[8, 20, 1.2, 8], [10, 30, 1.5, 10], [15, 30, 2, 7], [20, 40, 2.5, 7], [25, 50, 3, 7], [30, 40, 4, 5]]) {
  add('springs', `spring-${d}-${h}`, L(`Feder Ø${d}×${h}`, `Spring Ø${d}×${h}`, `Yay Ø${d}×${h}`), () => [{ shape: 'spring', size: [d, d, h], radius: wire, count: turns }]);
}

// Open boxes and grid bins (42 mm raster).
const bin = (w, d, h, r, group) => [
  { shape: 'roundbox', size: [w, d, h], radius: r, group },
  { shape: 'roundbox', size: [w - 2.4, d - 2.4, h], radius: Math.max(0.5, r - 1.2), hole: true, group, position: [0, 0, h / 2 + 1.2] },
];
for (const [w, d, h] of [[40, 30, 20], [60, 40, 25], [80, 50, 30], [100, 60, 30], [120, 80, 40], [150, 100, 40], [50, 50, 60], [70, 70, 15]]) {
  add('boxes', `box-${w}-${d}-${h}`, L(`Dose ${w}×${d}×${h}`, `Box ${w}×${d}×${h}`, `Kutu ${w}×${d}×${h}`), group => bin(w, d, h, 4, group));
}
for (const x of [1, 2, 3, 4]) for (const y of [1, 2, 3]) for (const h of [21, 42]) {
  add('boxes', `bin-${x}-${y}-${h}`, L(`Rasterbox ${x}×${y}, ${h} hoch`, `Grid bin ${x}×${y}, ${h} tall`, `Izgara kutu ${x}×${y}, ${h}`), group => bin(x * 42 - 0.5, y * 42 - 0.5, h, 3.75, group));
}

const prism = (id, names, points, size) => add('home', id, names, () => [{ shape: 'extrude', size, points, rotation: [90, 0, 0], position: [0, 0, size[1] / 2] }]);
prism('phone-stand', L('Handyständer', 'Phone stand', 'Telefon standı'), [[0, 0], [80, 0], [80, 18], [72, 18], [72, 8], [62, 8], [30, 75], [20, 70], [46, 8], [0, 8]], [80, 75, 70]);
prism('tablet-stand', L('Tabletständer', 'Tablet stand', 'Tablet standı'), [[0, 0], [110, 0], [110, 22], [101, 22], [101, 9], [86, 9], [42, 100], [31, 95], [68, 9], [0, 9]], [110, 100, 90]);
prism('wall-hook', L('Wandhaken', 'Wall hook', 'Duvar askısı'), [[0, 0], [6, 0], [6, 30], [24, 30], [30, 36], [30, 46], [25, 46], [25, 38], [22, 35], [6, 35], [6, 60], [0, 60]], [30, 60, 14]);
prism('s-hook', L('S-Haken', 'S hook', 'S kanca'), [[0, 0], [20, 0], [20, 26], [6, 26], [6, 44], [16, 44], [16, 36], [20, 36], [20, 49], [2, 49], [2, 22], [16, 22], [16, 4], [4, 4], [4, 12], [0, 12]], [20, 49, 8]);
prism('bracket', L('Winkel mit Strebe', 'Corner brace', 'Köşebent'), [[0, 0], [50, 0], [50, 5], [5, 50], [0, 50]], [50, 50, 20]);
prism('doorstop', L('Türstopper', 'Door stop', 'Kapı takozu'), [[0, 0], [100, 0], [100, 4], [0, 28]], [100, 28, 40]);
prism('cable-clip', L('Kabelclip', 'Cable clip', 'Kablo klipsi'), [[0, 0], [20, 0], [20, 3], [15, 3], [15, 10], [12, 13], [7, 13], [5, 11], [8, 9], [9, 10], [11, 10], [12, 9], [12, 3], [0, 3]], [20, 13, 10]);
prism('bag-clip', L('Kartenhalter', 'Card holder', 'Kart tutucu'), [[0, 0], [30, 0], [30, 14], [19, 14], [18, 5], [12, 5], [11, 14], [0, 14]], [30, 14, 50]);
add('home', 'pen-cup', L('Stifteköcher', 'Pen cup', 'Kalemlik'), group => [{ shape: 'cylinder', size: [70, 70, 100], segments: 96, group }, { shape: 'cylinder', size: [64, 64, 100], segments: 96, hole: true, group, position: [0, 0, 52.5] }]);
add('home', 'vase', L('Vase', 'Vase', 'Vazo'), () => [{ shape: 'revolve', size: [70, 70, 120], segments: 96, points: [[0, 0], [22, 0], [34, 35], [20, 85], [28, 120], [25, 120], [17, 85], [31, 35], [20, 3], [0, 3]] }]);
add('home', 'bowl', L('Schale', 'Bowl', 'Kase'), () => [{ shape: 'revolve', size: [100, 100, 40], segments: 96, points: [[0, 0], [30, 0], [50, 40], [47, 40], [28, 3], [0, 3]] }]);
add('home', 'funnel', L('Trichter', 'Funnel', 'Huni'), () => [{ shape: 'revolve', size: [80, 80, 90], segments: 96, points: [[5, 0], [7, 0], [7, 40], [40, 88], [40, 90], [38, 90], [5, 41]] }]);
add('home', 'knob', L('Drehknopf', 'Knob', 'Düğme'), group => [{ shape: 'extrude', size: [30, 30, 14], points: curve(96, t => { const r = 1 + 0.08 * Math.cos(12 * t); return [r * Math.cos(t), r * Math.sin(t)]; }), group }, { shape: 'cylinder', size: [6.2, 6.2, 20], hole: true, group, position: [0, 0, 2] }]);
add('home', 'coaster', L('Untersetzer', 'Coaster', 'Bardak altlığı'), group => [{ shape: 'cylinder', size: [95, 95, 6], segments: 96, group }, { shape: 'cylinder', size: [88, 88, 6], segments: 96, hole: true, group, position: [0, 0, 6] }]);

for (const d of [3, 4, 5]) for (const h of [3, 5, 8, 10, 15, 20]) {
  add('spacers', `spacer-${d}-${h}`, L(`Hülse M${d}, ${h} mm`, `Spacer M${d}, ${h} mm`, `Ara parça M${d}, ${h} mm`), () => [{ shape: 'tube', size: [d * 2.4, d * 2.4, h], radius: (d * 2.4 - d - 0.3) / 2 }]);
}

export const CATALOG = items;

export const MATERIALS = {
  PLA: [210, 60, 80], 'PLA Silk': [220, 60, 50], 'PLA Matte': [215, 60, 80], 'PLA-CF': [225, 60, 70], 'PLA Wood': [205, 55, 50],
  PETG: [240, 80, 60], 'PETG-CF': [250, 80, 55], ABS: [250, 100, 80], ASA: [260, 100, 80], 'TPU 95A': [225, 45, 25],
  PA: [270, 90, 60], 'PA-CF': [285, 90, 50], PC: [285, 110, 60], PP: [235, 90, 40], HIPS: [240, 100, 60], PVA: [215, 60, 40],
};
