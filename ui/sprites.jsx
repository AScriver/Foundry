import { memo, useLayoutEffect, useRef } from 'react';

// Tiny original 52×42 pixel machines. All shapes land on integer pixels.
export const colors = {
  input: '#63c3ff',
  planner: '#ad97ff',
  developer: '#ff985c',
  reviewer: '#d79aff',
  terminal: '#5ce1b5',
  shield: '#ffcb63',
  output: '#6bcded',
  bot: '#72d8ff',
};
const palettes = {
  blue: ['#102047', '#20467b', '#3278cf', '#56b4ff', '#9cdeff', '#e1fbff'],
  teal: ['#0c303a', '#166162', '#1da18d', '#47e6ac', '#8affdc', '#ddfff8'],
  violet: ['#281640', '#54339e', '#8053df', '#aa8aff', '#ddc6ff', '#ffefff'],
  pink: ['#331749', '#732b98', '#ab52ce', '#dd8af9', '#f2c2ff', '#fff0ff'],
  orange: ['#471c23', '#913522', '#de541a', '#ff8927', '#ffc457', '#ffffc3'],
  gold: ['#512629', '#a34c1e', '#ed8b16', '#ffc132', '#ffe577', '#fff9da'],
  steel: ['#17182c', '#373955', '#646687', '#959ac0', '#cbd3eb', '#f6faff'],
};
function draw(c, id) {
  const ink = '#0b0b19',
    dark = '#181a32',
    black = '#070d1d',
    s = palettes.steel,
    b = palettes.blue,
    g = palettes.teal,
    o = palettes.orange,
    y = palettes.gold;
  const p = { planner: palettes.violet, developer: o, reviewer: palettes.pink, bot: b }[id] || b;
  const r = (x, t, w, h, color) => {
    c.fillStyle = color;
    c.fillRect(x, t, w, h);
  };
  const dot = (x, t, color) => r(x, t, 1, 1, color);
  function line(x, t, end, v, color, k = 1) {
    const d = Math.max(Math.abs(end - x), Math.abs(v - t), 1);
    for (let i = 0; i <= d; i++)
      r(Math.round(x + ((end - x) * i) / d), Math.round(t + ((v - t) * i) / d), k, k, color);
  }
  function panel(x, t, w, h, fill, cut = 1) {
    r(x, t + cut, w, h - 2 * cut, fill);
    r(x + cut, t, w - 2 * cut, h, fill);
    for (let i = 1; i < cut; i++) r(x + i, t + cut - i, w - i * 2, h - (cut - i) * 2, fill);
  }
  function metal(x, t, w, h, pal, cut = 2) {
    panel(x - 1, t - 1, w + 2, h + 2, ink, cut);
    panel(x, t, w, h, pal[1], cut);
    panel(x, t, w - 1, h - 2, pal[2], cut);
    panel(x + 1, t, w - 3, h - 3, pal[3], cut - 1);
    r(x + cut, t, w - 2 * cut, 1, pal[5]);
    r(x + 1, t + cut, 1, h - 2 * cut - 1, pal[4]);
    r(x + cut + 1, t + 1, Math.max(2, (w / 3) | 0), 1, pal[4]);
    r(x + w - 2, t + cut, 1, h - 2 * cut, pal[2]);
  }
  function shine(x, t, cl) {
    line(x - 2, t, x + 2, t, cl);
    line(x, t - 2, x, t + 2, cl);
    dot(x, t, '#fff');
  }
  function tick(x, t, cl) {
    line(x, t + 3, x + 4, t + 7, cl, 3);
    line(x + 4, t + 7, x + 11, t, cl, 3);
  }
  c.clearRect(0, 0, 52, 42);
  panel(6, 36, 40, 4, '#0b0d1999', 2);
  r(12, 37, 28, 2, black);
  if (id === 'input') {
    metal(9, 20, 34, 16, b, 3);
    panel(11, 21, 30, 10, b[0], 2);
    r(12, 22, 28, 7, ink);
    panel(14, 5, 24, 23, dark, 2);
    r(16, 4, 17, 23, s[4]);
    r(17, 3, 15, 22, s[5]);
    r(31, 8, 6, 19, s[4]);
    for (let i = 0; i < 5; i++) r(32, 3 + i, i + 1, 1, b[3]);
    r(31, 8, 6, 1, b[2]);
    r(31, 4, 1, 5, b[2]);
    r(19, 8, 8, 2, b[2]);
    r(19, 12, 14, 1, s[3]);
    r(19, 15, 12, 1, s[3]);
    r(19, 18, 14, 1, s[3]);
    r(19, 21, 8, 1, s[3]);
    r(16, 24, 21, 3, b[4]);
    metal(7, 26, 38, 11, b);
    r(16, 26, 20, 3, b[1]);
    r(17, 25, 18, 3, ink);
    r(19, 28, 14, 1, b[3]);
    r(11, 31, 5, 2, g[4]);
    r(36, 31, 4, 2, b[0]);
    r(19, 35, 14, 1, b[2]);
    shine(9, 12, b[4]);
    dot(43, 16, b[4]);
    r(40, 7, 2, 2, b[2]);
  } else if (id === 'terminal') {
    metal(16, 33, 20, 5, s, 1);
    r(21, 28, 10, 6, s[1]);
    r(23, 30, 6, 4, s[2]);
    metal(7, 6, 38, 25, s, 3);
    r(11, 8, 29, 1, s[5]);
    panel(10, 9, 32, 17, ink, 2);
    panel(11, 10, 30, 15, g[0], 2);
    panel(13, 11, 26, 13, '#10222e', 1);
    for (let i = 0; i < 3; i++) r(13, 13 + 4 * i, 26, 1, '#19383e');
    tick(19, 12, g[2]);
    tick(19, 11, g[4]);
    line(24, 18, 30, 12, g[5]);
    r(12, 27, 10, 1, s[2]);
    r(35, 27, 4, 1, g[4]);
    r(36, 28, 2, 1, g[2]);
    shine(46, 8, g[3]);
    shine(5, 24, g[3]);
  } else if (id === 'shield') {
    for (let i = 0; i < 3; i++) {
      r(5 + i * 2, 15 + i * 4, 12, 3, y[1]);
      r(5 + i * 2, 15 + i * 4, 12, 1, y[4]);
      r(5 + i * 2, 16 + i * 4, 12, 1, y[2]);
      r(35, 15 + i * 4, 12 - i * 2, 3, y[1]);
      r(35, 15 + i * 4, 12 - i * 2, 1, y[4]);
      r(35, 16 + i * 4, 12 - i * 2, 1, y[2]);
    }
    for (let i = -14; i <= 14; i++) {
      const d = Math.abs(i),
        top = 3 + Math.floor(d * 0.36),
        end = (38 - Math.floor(d * 0.6) - Math.max(0, d - 8) ** 2 / 4) | 0;
      r(26 + i, top - 1, 1, end - top + 2, ink);
      r(26 + i, top, 1, end - top, y[1]);
      r(26 + i, top, 1, end - top - 2, i < 0 ? y[3] : y[2]);
      r(26 + i, top, 1, 2, y[5]);
      if (d < 13) r(26 + i, top + 2, 1, end - top - 6, y[4]);
      if (d < 11) {
        r(26 + i, top + 4, 1, end - top - 10, y[1]);
        r(26 + i, top + 5, 1, end - top - 12, i < 0 ? '#523439' : '#392632');
      }
    }
    tick(20, 15, y[2]);
    tick(20, 14, y[5]);
    shine(10, 6, y[4]);
    shine(42, 31, y[3]);
    r(42, 6, 2, 2, y[3]);
  } else if (id === 'output') {
    for (let i = -14; i <= 14; i++) {
      const d = Math.abs(i),
        top = 4 + Math.round(d * 0.43);
      r(26 + i, top - 1, 1, 36 - 2 * (top - 4), ink);
      r(26 + i, top, 1, 34 - 2 * (top - 4), i < 0 ? b[3] : b[2]);
      const h = 13 - 2 * (top - 4);
      r(26 + i, top, 1, h, b[4]);
      r(26 + i, top, 1, 1, b[5]);
      r(26 + i, top + h, 1, 1, b[1]);
      r(26 + i, top + h + 1, 1, 3, i < 0 ? b[4] : b[3]);
      r(26 + i, top + h + 4, 1, 1, b[1]);
      if (d < 2 || d === 14) r(26 + i, top + h, 1, 19, b[1]);
      if (d > 5 && d < 10) r(26 + i, top + h, 1, 20, i < 0 ? g[4] : g[3]);
    }
    line(19, 8, 31, 13, g[5], 3);
    line(32, 8, 19, 13, g[5], 3);
    r(14, 23, 4, 4, b[5]);
    r(15, 24, 2, 1, b[2]);
    shine(8, 11, g[4]);
    shine(43, 6, b[3]);
    shine(44, 28, b[5]);
    dot(15, 4, b[4]);
    r(5, 20, 2, 2, b[1]);
  } else {
    const build = id === 'developer',
      review = id === 'reviewer',
      plan = id === 'planner';
    // articulated feet, chest, earmuffs and reflective visor
    metal(14, 32, 10, 6, s, 1);
    metal(28, 32, 10, 6, s, 1);
    metal(16, 23, 20, 12, p, 3);
    r(21, 26, 10, 6, p[0]);
    r(23, 28, 6, 2, p[4]);
    r(25, 28, 2, 2, p[5]);
    metal(10, 25, 6, 9, s);
    metal(36, 25, 6, 9, s);
    if (!build) {
      r(25, 4, 2, 6, s[2]);
      r(25, 4, 1, 6, p[4]);
      metal(23, 1, 6, 5, p, 1);
      r(24, 2, 2, 2, p[5]);
    }
    metal(8, 14, 36, 8, p, 2);
    metal(11, 8, 30, 18, plan ? p : s, 4);
    r(14, 11, 23, 2, plan ? p[4] : s[4]);
    panel(14, 12, 24, 12, ink, 3);
    panel(15, 13, 22, 9, '#12182e', 2);
    line(16, 17, 19, 14, '#292d49', 2);
    line(20, 16, 22, 14, '#292d49');
    for (const x of [19, 30]) {
      r(x - 1, 16, 5, 5, p[0]);
      r(x, 16, 3, 5, p[3]);
      r(x, 16, 3, 3, p[4]);
      r(x, 16, 2, 2, p[5]);
    }
    r(15, 24, 22, 1, plan ? p[3] : s[3]);
    r(19, 24, 10, 1, plan ? p[4] : s[4]);
    if (build) {
      metal(13, 4, 26, 9, o, 4);
      r(17, 4, 18, 2, o[3]);
      r(18, 4, 16, 1, o[4]);
      metal(23, 2, 6, 10, o, 1);
      metal(9, 10, 34, 4, o, 1);
      r(12, 11, 27, 1, o[4]);
      r(14, 11, 6, 1, o[5]);
      line(35, 34, 44, 25, dark, 4);
      line(35, 33, 44, 24, s[3], 3);
      line(35, 33, 44, 24, s[5]);
      panel(41, 21, 8, 8, s[3], 2);
      r(45, 21, 4, 3, ink);
      r(46, 23, 3, 2, ink);
      r(42, 22, 2, 3, s[5]);
      metal(34, 30, 6, 5, o, 1);
      shine(6, 21, y[4]);
      shine(43, 6, y[3]);
    } else if (review) {
      line(39, 27, 45, 33, ink, 5);
      line(39, 27, 45, 33, p[2], 4);
      line(40, 27, 46, 33, p[4]);
      panel(29, 16, 15, 15, ink, 4);
      panel(30, 17, 13, 13, y[3], 4);
      panel(31, 18, 11, 11, p[0], 3);
      panel(32, 19, 9, 9, '#554984', 3);
      line(33, 23, 36, 20, p[5], 2);
      line(36, 26, 39, 23, p[4]);
      shine(8, 8, p[4]);
      shine(45, 12, p[3]);
    } else if (plan) {
      metal(12, 28, 28, 10, b, 1);
      r(15, 29, 22, 7, b[2]);
      r(18, 30, 6, 5, b[4]);
      r(19, 31, 4, 3, b[2]);
      r(24, 32, 6, 1, b[5]);
      r(29, 31, 4, 4, b[4]);
      metal(11, 27, 4, 12, s, 1);
      metal(37, 27, 4, 12, s, 1);
      shine(45, 7, p[3]);
      shine(6, 23, p[4]);
    }
  }
}
export const Sprite = memo(function Sprite({ id, size = 110 }) {
  const ref = useRef(null);
  useLayoutEffect(() => draw(ref.current.getContext('2d'), id), [id]);
  return <canvas ref={ref} className="sprite" width="52" height="42" style={{ width: size }} aria-hidden="true" />;
});
export function Mark() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true" shapeRendering="crispEdges">
      <path fill="#fb7136" d="M2 10H6V13H10V10H14V13H18V5H24V13H29V28H2Z" />
      <path fill="#ffab61" d="M2 10H6V13H10V16H2ZM10 10H14V13H18V16H10ZM18 5H24V8H18ZM26 13H29V16H26Z" />
      <path fill="#b9371a" d="M2 26H29V29H2ZM24 8V13H22V8Z" />
      <path fill="#17171b" d="M6 19H10V23H6ZM13 19H17V23H13ZM20 19H25V29H20Z" />
      <path fill="#f8dbc2" d="M20 0H24V2H20ZM25 2H29V4H25Z" />
    </svg>
  );
}
