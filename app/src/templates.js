// Ready-made parts, built from the same operations Claude and the user have.

// Screw sizes in mm: clearance hole, head diameter, head height, insert hole, nut width across corners, nut height.
export const SCREWS = {
  M2: [2.4, 4.2, 2, 3.2, 4.6, 1.7], 'M2.5': [2.9, 5, 2.5, 3.6, 5.8, 2.1], M3: [3.4, 6, 3, 4, 6.4, 2.6], M4: [4.5, 7.5, 4, 5.6, 8.1, 3.4],
  M5: [5.5, 9, 5, 6.4, 9.2, 4.2], M6: [6.6, 10.5, 6, 8, 11.5, 5.2], M8: [9, 13.5, 8, 10, 15, 6.8],
};
export const MAGNETS = { '5x2': [5, 2], '6x2': [6, 2], '8x3': [8, 3], '10x2': [10, 2], '10x5': [10, 5] };

const add = (op, shape, size, extra = {}) => op('add', { shape, size, ...extra });
const hole = (d, h, z, x = 0, y = 0) => ({ shape: 'cylinder', size: [d, d, h], hole: true, position: [x, y, z] });

export function hardware(kind, size) {
  if (kind === 'magnet') {
    const [d, h] = MAGNETS[size];
    return [{ ...hole(d + 0.2, h + 0.2, (h + 0.2) / 2), name: `Magnet ${size}` }];
  }
  const [clear, head, headH, insert, nut, nutH] = SCREWS[size];
  if (kind === 'clearance') return [{ ...hole(clear, 30, 15), name: `${size} hole` }];
  if (kind === 'insert') return [{ ...hole(insert, clear * 2, clear), name: `${size} insert` }];
  if (kind === 'nut') return [{ shape: 'prism', segments: 6, size: [nut + 0.3, (nut + 0.3) * 1.1547, nutH + 0.2], hole: true, position: [0, 0, nutH / 2], name: `${size} nut` }];
  return [{ ...hole(clear, 30, 15), name: `${size} shaft` }, { ...hole(head + 0.4, headH + 0.2, 30 - headH / 2), name: `${size} head` }];
}

export const TEMPLATES = {
  async calcube(op) {
    await add(op, 'box', [20, 20, 20], { name: '20 mm' });
  },
  async tolerance(op, group) {
    await add(op, 'box', [86, 18, 5], { name: 'Test plate', group });
    for (const [i, gap] of [0.1, 0.15, 0.2, 0.3, 0.4, 0.5].entries()) {
      const x = -35 + i * 14;
      await op('add', { ...hole(8 + gap * 2, 12, 2.5, x), group, name: `hole +${gap}` });
      await add(op, 'cylinder', [8, 8, 5], { position: [x, 20, 2.5], name: `pin +${gap}` });
    }
  },
  async boxlid(op, group) {
    await add(op, 'roundbox', [60, 40, 25], { radius: 5, group, name: 'Box' });
    await add(op, 'roundbox', [56, 36, 25], { radius: 3, hole: true, group, position: [0, 0, 14.5] });
    await add(op, 'roundbox', [60, 40, 2], { radius: 5, position: [0, 48, 1], name: 'Lid' });
    await add(op, 'roundbox', [55.6, 35.6, 3], { radius: 2.8, position: [0, 48, 3.5], group: group + 1, name: 'Lip' });
    await add(op, 'roundbox', [52, 32, 6], { radius: 1.5, position: [0, 48, 5], hole: true, group: group + 1 });
  },
  async overhangtest(op) {
    await add(op, 'box', [8, 24, 40], { position: [0, 0, 20], name: 'Post' });
    for (const [i, angle] of [30, 45, 60, 70].entries()) {
      await add(op, 'box', [3, 4, 16], { position: [4 + Math.sin(angle * Math.PI / 180) * 7, -8 + i * 5.3, 28], rotation: [0, angle, 0], name: `${angle}°` });
    }
  },
  async rainbow(op) {
    const colors = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#3e8ed0', '#8e4ec6'];
    for (const [i, color] of colors.entries()) {
      await add(op, 'cylinder', [18, 18, 5], { position: [80, 0, 2.5 + i * 5], color, name: `Buddy ${i + 1}` });
    }
  },
};
