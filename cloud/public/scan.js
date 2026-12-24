/* Repérage des bords d'un ticket, recadrage et redressement, dans le téléphone.
   Un cadre est une liste de 4 points [x, y] entre 0 et 1 : haut gauche, haut droit, bas droit, bas gauche. */
{
const SIDE = 200; // côté de l'image réduite utilisée pour chercher les bords
const small = document.createElement('canvas'), ctx = small.getContext('2d', { willReadFrequently: true });

/* Le papier est clair et sans couleur : son canal le plus faible (r, v ou b) reste élevé, pas celui d'une table en bois */
const paperMap = (src, w, h) => {
  small.width = w; small.height = h; ctx.drawImage(src, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data, a = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let i = 0; i < a.length; i++) a[i] = Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { // le maximum des voisins efface le texte imprimé
    let m = 0;
    for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) m = Math.max(m, a[j * w + i]);
    out[y * w + x] = m;
  }
  return out;
};
/* Seuil d'Otsu, et écart entre le clair et le sombre */
const threshold = map => {
  const n = new Array(256).fill(0); let all = 0;
  for (const v of map) { n[v]++; all += v; }
  let best = 0, cut = 0, gap = 0, count = 0, sum = 0;
  for (let t = 0; t < 255; t++) {
    count += n[t]; sum += t * n[t];
    const rest = map.length - count; if (!count || !rest) continue;
    const d = (all - sum) / rest - sum / count, score = count * rest * d * d;
    if (score > best) { best = score; cut = t; gap = d; }
  }
  return { cut, gap };
};
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const hull = pts => {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = list => { const s = []; for (const p of list) { while (s.length > 1 && cross(s[s.length - 2], s[s.length - 1], p) <= 0) s.pop(); s.push(p); } s.pop(); return s; };
  return [...half(pts), ...half([...pts].reverse())];
};
const area = q => Math.abs(q.reduce((t, p, i) => { const n = q[(i + 1) % q.length]; return t + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
/* Le plus grand quadrilatère posé sur l'enveloppe */
const bestQuad = h => {
  while (h.length > 22) { // retire les points qui comptent le moins
    let k = 0, min = Infinity;
    h.forEach((p, i) => { const c = Math.abs(cross(h[(i + h.length - 1) % h.length], p, h[(i + 1) % h.length])); if (c < min) { min = c; k = i; } });
    h.splice(k, 1);
  }
  let best = null, max = 0;
  for (let a = 0; a < h.length; a++) for (let b = a + 1; b < h.length; b++) for (let c = b + 1; c < h.length; c++) for (let d = c + 1; d < h.length; d++) {
    const s = area([h[a], h[b], h[c], h[d]]); if (s > max) { max = s; best = [h[a], h[b], h[c], h[d]]; }
  }
  return best;
};
const order = q => {
  const cx = q.reduce((t, p) => t + p[0], 0) / 4, cy = q.reduce((t, p) => t + p[1], 0) / 4;
  const s = [...q].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const first = s.reduce((k, p, i) => p[0] + p[1] < s[k][0] + s[k][1] ? i : k, 0);
  return [0, 1, 2, 3].map(i => s[(first + i) % 4]);
};
const find = (src, sw, sh) => {
  const k = SIDE / Math.max(sw, sh), w = Math.max(8, Math.round(sw * k)), h = Math.max(8, Math.round(sh * k));
  const map = paperMap(src, w, h), { cut, gap } = threshold(map);
  if (gap < 35) return null; // tout se ressemble : pas de bord fiable
  const seen = new Uint8Array(w * h), stack = [];
  let top = null;
  for (let s = 0; s < map.length; s++) {
    if (seen[s] || map[s] <= cut) continue;
    const edge = []; let size = 0; seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w; size++;
      let border = false;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || map[ny * w + nx] <= cut) { border = true; continue; }
        const j = ny * w + nx; if (!seen[j]) { seen[j] = 1; stack.push(j); }
      }
      if (border) edge.push([x, y]);
    }
    if (!top || size > top.size) top = { size, edge };
  }
  if (!top || top.size < .06 * w * h) return null;
  const env = hull(top.edge); if (env.length < 4) return null;
  const whole = area(env), q = bestQuad([...env]), a = q && area(q);
  if (!q || a > .96 * w * h || a / whole < .85 || top.size / whole < .7) return null; // trop loin d'un rectangle
  if (q.filter(([x, y]) => x < 2 || y < 2 || x > w - 3 || y > h - 3).length > 2) return null; // c'est le fond, pas un ticket
  return order(q).map(([x, y]) => [Math.min(1, x / (w - 1)), Math.min(1, y / (h - 1))]);
};

/* Transformation qui envoie le rectangle w × h sur les 4 coins */
const homography = (q, w, h) => {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / det, k = (dx1 * sy - sx * dy1) / det;
  return [(x1 - x0 + g * x1) / w, (x3 - x0 + k * x3) / h, x0, (y1 - y0 + g * y1) / w, (y3 - y0 + k * y3) / h, y0, g / w, k / h];
};
const warp = (canvas, quad, max = 1800) => {
  const W = canvas.width, H = canvas.height, q = quad.map(([x, y]) => [x * (W - 1), y * (H - 1)]);
  const len = (a, b) => Math.hypot(q[a][0] - q[b][0], q[a][1] - q[b][1]);
  let w = Math.max(len(0, 1), len(3, 2)), h = Math.max(len(0, 3), len(1, 2));
  const k = Math.min(1, max / Math.max(w, h)); w = Math.max(16, Math.round(w * k)); h = Math.max(16, Math.round(h * k));
  const m = homography(q, w, h), src = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const c = out.getContext('2d'), img = c.createImageData(w, h), d = img.data;
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const z = m[6] * x + m[7] * y + 1;
    const u = Math.min(W - 1.001, Math.max(0, (m[0] * x + m[1] * y + m[2]) / z)), v = Math.min(H - 1.001, Math.max(0, (m[3] * x + m[4] * y + m[5]) / z));
    const i = u | 0, j = v | 0, a = u - i, b = v - j, p = (j * W + i) * 4, r = p + W * 4;
    for (let n = 0; n < 3; n++) d[o + n] = (src[p + n] * (1 - a) + src[p + 4 + n] * a) * (1 - b) + (src[r + n] * (1 - a) + src[r + 4 + n] * a) * b;
    d[o + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  return out;
};

/* Copie en gris, sans ombres, pour la lecture du texte : chaque point est comparé à la clarté du papier autour */
const flatten = canvas => {
  const w = canvas.width, h = canvas.height, src = canvas.getContext('2d').getImageData(0, 0, w, h), d = src.data;
  const R = Math.max(12, Math.round(w / 40)), g = new Uint8Array(w * h), sum = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, line = 0; x < w; x++) {
    const i = y * w + x; g[i] = d[i * 4] * .3 + d[i * 4 + 1] * .59 + d[i * 4 + 2] * .11;
    line += g[i]; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + line;
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1), y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1), W = w + 1;
    const mean = (sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
    const i = y * w + x, v = Math.max(0, Math.min(255, (g[i] / (mean + 1) - .45) * 480));
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
  }
  out.getContext('2d').putImageData(src, 0, 0);
  return out;
};
globalThis.scan = { find, warp, flatten };
}
