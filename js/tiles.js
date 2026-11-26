// ============================================================
// FLIESENSPIEGEL – Fliesenflächen mit Verband, Fuge, Zuschnitten
// und Massenauszug (Fliesen, Fugenmörtel, Kleber, Silikon, Sockel)
// ============================================================
import * as G from './geom.js';
import { state, nid, fmtNum } from './model.js';
import { Tool, PlaceTool } from './tools.js';
import { emit, textWidth } from './render.js';
import { download } from './export.js';

export const VERBAND = {
  raster: { label: 'Kreuzfuge (Raster)', shift: 0 },
  halb: { label: '½-Verband (Halbverband)', shift: 1 / 2 },
  drittel: { label: '⅓-Verband', shift: 1 / 3 },
  viertel: { label: '¼-Verband', shift: 1 / 4 },
  diagonal: { label: 'Diagonal (45°)', shift: 0, rot: 45 },
  fischgrat: { label: 'Fischgrät (90°)', herring: true, rot: -45 },
};
export const FORMATS = [[100, 100], [150, 150], [200, 200], [75, 300], [100, 300], [200, 250], [250, 400], [300, 300], [300, 600], [300, 1200], [450, 900], [600, 600], [600, 1200], [800, 800], [1000, 1000], [1200, 1200], [200, 1200]];
const START = [['ecke', 'Ecke (ganze Fliese)'], ['mitte-fliese', 'Fliese mittig'], ['mitte-fuge', 'Fuge mittig']];

export const TILE_DEFAULTS = { tw: 300, th: 600, f: 3, td: 9, verband: 'halb', orient: 'liegend', dir: 'auto', start: 'mitte-fuge', ox: 0, oy: 0, zahn: 'auto', pack: 0, zuschlag: 'auto', sockel: false, sockelH: 60, hi: true };

// ---------- Hilfen ----------
function clipConvex(subject, clip) { // Sutherland–Hodgman: beliebiges Polygon gegen konvexes Rechteck (ccw)
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const A = clip[i], B = clip[(i + 1) % clip.length], inp = out; out = [];
    const side = (p) => (B.x - A.x) * (p.y - A.y) - (B.y - A.y) * (p.x - A.x);
    for (let k = 0; k < inp.length; k++) {
      const P = inp[k], Q = inp[(k + 1) % inp.length]; const sp = side(P), sq = side(Q);
      if (sp >= 0) out.push(P);
      if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push({ x: P.x + (Q.x - P.x) * t, y: P.y + (Q.y - P.y) * t }); }
    }
  }
  return out;
}
const area = (p) => Math.abs(G.polyArea(p));
function clean(p) { // kollineare Punkte und Null-Flächen-Spitzen (Clipping-Brücken) entfernen
  const q = p.slice(); let ch = true;
  while (ch && q.length > 3) {
    ch = false;
    for (let i = 0; i < q.length && q.length > 3; i++) {
      const a = q[(i + q.length - 1) % q.length], b = q[i], c = q[(i + 1) % q.length];
      const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cr) < 1e-3 * (G.dist(a, b) + G.dist(b, c) + 1) || G.dist(a, b) < 1e-6) { q.splice(i, 1); ch = true; i--; }
    }
  }
  return q;
}
function autoDir(pts) {
  let best = 0, bl = -1;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; const l = G.dist(a, b); if (l > bl) { bl = l; best = G.deg(G.ang(a, b)); } }
  return ((Math.round(best * 100) / 100) % 180 + 180) % 180;
}
function centroid(p) {
  let A = 0, cx = 0, cy = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const f = p[j].x * p[i].y - p[i].x * p[j].y; A += f; cx += (p[j].x + p[i].x) * f; cy += (p[j].y + p[i].y) * f; }
  return Math.abs(A) < 1e-9 ? p[0] : { x: cx / (3 * A), y: cy / (3 * A) };
}
const rotP = (p, a) => { const c = Math.cos(a), s = Math.sin(a); return { x: p.x * c - p.y * s, y: p.x * s + p.y * c }; };

// Fliesenmaße im Musterrahmen: L = lange Seite entlang x
function dims(e) { const a = +e.tw || 300, b = +e.th || 300; return { L: Math.max(a, b), S: Math.min(a, b), f: Math.max(0, +e.f || 0) }; }

// ---------- Muster ----------
// liefert Rechtecke (Fliese ohne Fuge) im Musterrahmen + Verschiebungsvektoren
function patternRects(e, P, range) {
  const V = VERBAND[e.verband] || VERBAND.raster; const { L, S, f } = dims(e);
  const out = [];
  if (V.herring) {
    const p = S + f, q = L + f; // Ketten entlang (p,p), Versatz (q,-q)
    const t1 = { x: p, y: p }, t2 = { x: q, y: -q };
    // Koordinaten im Basis t1/t2 für die Eckpunkte des Bereichs
    const det = t1.x * t2.y - t1.y * t2.x;
    const co = (x, y) => ({ a: (x * t2.y - y * t2.x) / det, b: (t1.x * y - t1.y * x) / det });
    const cs = [co(range.x0, range.y0), co(range.x1, range.y0), co(range.x1, range.y1), co(range.x0, range.y1)];
    const a0 = Math.floor(Math.min(...cs.map((c) => c.a))) - 2, a1 = Math.ceil(Math.max(...cs.map((c) => c.a))) + 2;
    const b0 = Math.floor(Math.min(...cs.map((c) => c.b))) - 2, b1 = Math.ceil(Math.max(...cs.map((c) => c.b))) + 2;
    if ((a1 - a0) * (b1 - b0) > 40000) return out;
    for (let i = b0; i <= b1; i++) for (let k = a0; k <= a1; k++) {
      const ox = k * t1.x + i * t2.x, oy = k * t1.y + i * t2.y;
      out.push({ x: ox, y: oy, w: L, h: S });                                   // liegend
      out.push({ x: ox + L + f, y: oy + S - L, w: S, h: L });                   // stehend
    }
    return out;
  }
  const px = L + f, py = S + f;
  const j0 = Math.floor(range.y0 / py) - 1, j1 = Math.ceil(range.y1 / py) + 1;
  const i0 = Math.floor(range.x0 / px) - 2, i1 = Math.ceil(range.x1 / px) + 2;
  if ((j1 - j0) * (i1 - i0) > 60000) return out;
  for (let j = j0; j <= j1; j++) {
    const sh = (((j * V.shift) % 1) + 1) % 1 * px;
    for (let i = i0; i <= i1; i++) out.push({ x: i * px + sh, y: j * py, w: L, h: S });
  }
  return out;
}

function frameOf(e) {
  const th = G.rad(+e.dir || 0); const u = { x: Math.cos(th), y: Math.sin(th) }, v = G.perp(u);
  const V = VERBAND[e.verband] || VERBAND.raster;
  const { L, S } = dims(e);
  const standing = e.orient === 'stehend' && !V.herring && L !== S;
  const prot = G.rad((V.rot || 0) + (standing ? 90 : 0));
  return { u, v, prot, toL: (p) => ({ x: G.dot(p, u), y: G.dot(p, v) }), toW: (q) => ({ x: u.x * q.x + v.x * q.y, y: u.y * q.x + v.y * q.y }) };
}

// Fliesen berechnen (mit Cache): pieces = [{poly (Welt, Fugenachse), full, frac, narrow}]
const cache = new WeakMap();
export function tileLayout(e, override) {
  const key = override ? null : JSON.stringify([e.pts, e.holes, e.tw, e.th, e.f, e.verband, e.orient, e.dir, e.start, e.ox, e.oy]);
  if (key) { const c = cache.get(e); if (c && c.key === key) return c.L; }
  const F = frameOf(e); const { L, S, f } = dims(e);
  const outer = e.pts.map(F.toL); const holes = (e.holes || []).map((h) => h.map(F.toL));
  const bb = G.bboxOf(outer);
  const cen = centroid(outer);
  // Anker (Musterursprung) im lokalen Rahmen
  let O;
  const st = override?.start ?? e.start;
  if (st === 'mitte-fliese') O = G.sub(cen, rotP({ x: L / 2, y: S / 2 }, F.prot));
  else if (st === 'mitte-fuge') O = G.add(cen, rotP({ x: f / 2, y: f / 2 }, F.prot));
  else { // Ecke: Fliesenecke an die Bereichsecke (bezogen auf die Musterdrehung)
    const pr = outer.map((p) => rotP(p, -F.prot)); const pb = G.bboxOf(pr);
    O = rotP({ x: pb.x0, y: pb.y0 }, F.prot);
  }
  O = G.add(O, { x: +(override?.ox ?? e.ox) || 0, y: +(override?.oy ?? e.oy) || 0 });
  // Bereich im Musterrahmen
  const corners = [{ x: bb.x0, y: bb.y0 }, { x: bb.x1, y: bb.y0 }, { x: bb.x1, y: bb.y1 }, { x: bb.x0, y: bb.y1 }].map((p) => rotP(G.sub(p, O), -F.prot));
  const rb = G.bboxOf(corners); const m = L + 2 * f;
  const rects = patternRects(e, F, { x0: rb.x0 - m, y0: rb.y0 - m, x1: rb.x1 + m, y1: rb.y1 + m });
  const toLoc = (x, y) => G.add(O, rotP({ x, y }, F.prot));
  const tileA = L * S;
  const pieces = []; let full = 0, cut = 0, narrow = 0, sumFrac = 0;
  const lim = Math.max(50, S / 4);
  for (const r of rects) {
    const tile = [toLoc(r.x, r.y), toLoc(r.x + r.w, r.y), toLoc(r.x + r.w, r.y + r.h), toLoc(r.x, r.y + r.h)];
    const tb = G.bboxOf(tile);
    if (tb.x1 < bb.x0 || tb.x0 > bb.x1 || tb.y1 < bb.y0 || tb.y0 > bb.y1) continue;
    const cell = [toLoc(r.x - f / 2, r.y - f / 2), toLoc(r.x + r.w + f / 2, r.y - f / 2), toLoc(r.x + r.w + f / 2, r.y + r.h + f / 2), toLoc(r.x - f / 2, r.y + r.h + f / 2)];
    const pc = clipConvex(outer, tile); if (pc.length < 3) continue;
    let a = area(pc); for (const h of holes) { const hc = clipConvex(h, tile); if (hc.length > 2) a -= area(hc); }
    if (a < 1) continue;
    const frac = Math.min(1, a / tileA);
    if (frac > 0.9995) { full++; sumFrac += 1; if (!override) pieces.push({ poly: cell.map(F.toW), cell: cell.map(F.toW), full: true, frac: 1 }); continue; }
    // kleinste Abmessung des Zuschnitts (im Fliesenrahmen)
    const loc = pc.map((p) => rotP(p, -F.prot)); const lb = G.bboxOf(loc);
    const minDim = Math.min(lb.x1 - lb.x0, lb.y1 - lb.y0);
    const isNarrow = minDim < lim;
    cut++; sumFrac += frac; if (isNarrow) narrow++;
    if (!override) pieces.push({ poly: clean(clipConvex(outer, cell)).map(F.toW), cell: cell.map(F.toW), full: false, frac, narrow: isNarrow, minDim });
  }
  const A = area(outer) - holes.reduce((s, h) => s + area(h), 0);
  let perim = 0; for (const r of [e.pts, ...(e.holes || [])]) for (let i = 0; i < r.length; i++) perim += G.dist(r[i], r[(i + 1) % r.length]);
  const Lres = { pieces, full, cut, narrow, sumFrac, area: A, perim, L, S, f, lim };
  if (key) cache.set(e, { key, L: Lres });
  return Lres;
}

// Ausgangspunkt optimieren: möglichst wenige schmale Zuschnitte, dann wenige Zuschnitte
export function optimize(e) {
  const { L, S, f } = dims(e); const V = VERBAND[e.verband] || VERBAND.raster;
  const F = frameOf(e);
  const n = Math.abs(G.polyArea(e.pts)) / ((L + f) * (S + f));
  const stepsX = n > 1500 ? 6 : n > 400 ? 10 : 16, stepsY = stepsX;
  const ax = rotP(V.herring ? { x: S + f, y: S + f } : { x: L + f, y: 0 }, F.prot);
  const ay = rotP(V.herring ? { x: L + f, y: -(L + f) } : { x: 0, y: S + f }, F.prot);
  let best = null;
  for (let i = 0; i < stepsX; i++) for (let j = 0; j < stepsY; j++) {
    const o = { x: ax.x * i / stepsX + ay.x * j / stepsY, y: ax.y * i / stepsX + ay.y * j / stepsY };
    const r = tileLayout(e, { start: 'ecke', ox: o.x, oy: o.y });
    const cost = r.narrow * 1000 + r.cut;
    if (!best || cost < best.cost) best = { cost, o };
  }
  e.start = 'ecke'; e.opt = true; e.ox = Math.round(best.o.x * 10) / 10; e.oy = Math.round(best.o.y * 10) / 10;
  return best;
}

// ---------- Darstellung ----------
export function emitTiles(e, B, sc, st) {
  const Lt = tileLayout(e);
  const hi = e.hi !== false;
  const line = { color: st.color, lw: Math.min(st.lw, 0.18), dash: [] };
  for (const p of Lt.pieces) {
    if (p.poly.length < 3) continue;
    if (hi && !p.full) B.fill([p.poly], p.narrow ? '#f6b0a8' : '#fde3c3');
  }
  // Fugenlinien: jede Kante einmal zeichnen
  const rings = [e.pts, ...(e.holes || [])];
  const segs = []; const seen = new Set(); const k = (a) => Math.round(a.x * 2) + ',' + Math.round(a.y * 2);
  for (const p of Lt.pieces) for (let i = 0; i < 4; i++) {
    const a = p.cell[i], b = p.cell[(i + 1) % 4]; const kk = [k(a), k(b)].sort().join('|');
    if (seen.has(kk)) continue; seen.add(kk);
    for (const sg of G.clipSegToRings(a, b, rings)) segs.push(sg);
  }
  B.segs(segs, line);
  for (const h of e.holes || []) { B.fill([h], '#ffffff'); B.stroke(h, true, { color: st.color, lw: 0.35, dash: [] }); }
  B.stroke(e.pts, true, { color: st.color, lw: Math.max(0.35, st.lw), dash: [] });
  if (e.label !== false) {
    const c = centroid(e.pts); const h = 2.5 * sc;
    const t1 = `${e.name || 'Fliesen'} · ${fmtNum(+e.tw, 0)} × ${fmtNum(+e.th, 0)} · Fuge ${fmtNum(+e.f, 1)} · ${VERBAND[e.verband]?.label.split(' (')[0] || ''}${e.orient === 'stehend' && e.verband !== 'fischgrat' ? ' · stehend' : ''}`;
    const t2 = `${fmtNum(Lt.area / 1e6, 2)} m² · ${Lt.full} ganz · ${Lt.cut} Zuschnitte${Lt.narrow ? ` · ${Lt.narrow} schmal` : ''}`;
    const w = Math.max(textW(t1, h), textW(t2, h * 0.85)) / 2 + h * 0.4;
    B.fill([[{ x: c.x - w, y: c.y - 2.2 * h }, { x: c.x + w, y: c.y - 2.2 * h }, { x: c.x + w, y: c.y + 1.7 * h }, { x: c.x - w, y: c.y + 1.7 * h }]], '#ffffff');
    B.text({ x: c.x, y: c.y + 0.3 * h }, t1, h, 0, 'c', 'b', st.color);
    B.text({ x: c.x, y: c.y - 1.5 * h }, t2, h * 0.85, 0, 'c', 'b', st.color);
  }
}
const textW = (s, h) => textWidth(s, h);

// ---------- Massenauszug ----------
function autoZahn(e) { const m = Math.max(+e.tw, +e.th); return m <= 100 ? 4 : m <= 300 ? 6 : m <= 600 ? 8 : 10; }
const KLEBER = { 4: 1.5, 6: 2.2, 8: 2.8, 10: 3.5, 12: 4.2 }; // kg/m² Richtwerte (Dünnbett)
export function tileTakeoff(e) {
  const Lt = tileLayout(e); const A = Lt.area / 1e6;
  const tileM2 = (+e.tw) * (+e.th) / 1e6;
  const V = VERBAND[e.verband] || VERBAND.raster;
  const zs = e.zuschlag === 'auto' || e.zuschlag === undefined || e.zuschlag === '' ? (V.rot ? 15 : 10) : +e.zuschlag;
  const need = Lt.full + Lt.cut; // jeder Zuschnitt aus einer eigenen Fliese (sicher)
  const needReuse = Lt.full + Math.ceil(Lt.sumFrac - Lt.full); // bei Wiederverwendung der Reststücke
  const order = Math.ceil(Math.max(needReuse, A / tileM2) * (1 + zs / 100) - 1e-9);
  const rows = [];
  const add = (label, qty, unit, note) => rows.push({ label, qty, unit, note });
  add(`Fliesenfläche netto`, A, 'm²', `Umfang ${fmtNum(Lt.perim / 1000, 2)} m`);
  add(`Fliesen ${fmtNum(+e.tw, 0)} × ${fmtNum(+e.th, 0)} mm – ganze Fliesen`, Lt.full, 'Stk');
  add(`Fliesen – Zuschnitte`, Lt.cut, 'Stk', Lt.narrow ? `davon ${Lt.narrow} schmaler als ${fmtNum(Lt.lim, 0)} mm` : '');
  add(`Fliesen benötigt (ohne Zuschlag)`, needReuse, 'Stk', `Reststücke wiederverwendet – ohne Wiederverwendung ${need} Stk`);
  add(`Fliesen Bestellmenge inkl. ${zs} % Zuschlag`, order, 'Stk', `= ${fmtNum(order * tileM2, 2)} m²`);
  if (+e.pack > 0) add(`Pakete à ${fmtNum(+e.pack, 2)} m²`, Math.ceil(order * tileM2 / +e.pack - 1e-9), 'Pakete');
  // Fugenmörtel: (a + b) / (a·b) × Fugenbreite × Fugentiefe × 1,6 [kg/m²], alle Maße in mm
  const a = +e.tw, b = +e.th, fb = +e.f, ft = +e.td || 8;
  const fug = fb > 0 ? (a + b) / (a * b) * fb * ft * 1.6 : 0;
  if (fug > 0) add('Fugenmörtel', fug * A * 1.1, 'kg', `${fmtNum(fug, 2)} kg/m² (Fuge ${fmtNum(fb, 1)} × ${fmtNum(ft, 0)} mm) + 10 %`);
  const z = e.zahn === 'auto' || !e.zahn ? autoZahn(e) : +e.zahn;
  const kl = (KLEBER[z] || 2.8) * (Math.max(a, b) > 600 ? 1.3 : 1);
  add('Fliesenkleber (Richtwert)', kl * A, 'kg', `Zahnung ${z} mm, ca. ${fmtNum(kl, 1)} kg/m²${Math.max(a, b) > 600 ? ' inkl. Buttering' : ''}`);
  add('Silikon / Anschlussfugen', Lt.perim / 1000, 'lfm', `ca. ${Math.ceil(Lt.perim / 1000 / 10)} Kartuschen à 310 ml`);
  add('Fugenkreuze / Fugenkeile (ca.)', need, 'Stk');
  if (e.sockel) {
    const sh = +e.sockelH || 60; const strips = Math.max(1, Math.floor(Math.min(a, b) / (sh + 3)));
    const len = Math.max(a, b); const pieces = Math.ceil(Lt.perim / len); const tilesS = Math.ceil(pieces / strips * 1.1);
    add(`Sockel ${fmtNum(sh, 0)} mm hoch (aus Fliese geschnitten)`, Lt.perim / 1000, 'lfm', `${pieces} Streifen, ${strips} je Fliese → ${tilesS} Fliesen inkl. 10 %`);
  }
  return { rows, A, Lt, order, zs };
}

// ---------- Bedienung ----------
let C = null;
export function initTiles(ctx) { C = ctx; }
export function ensureTileLayer() {
  let L = state.doc.layers.find((l) => l.name === 'Fliesen');
  if (!L) { L = { id: 'Lf' + Date.now().toString(36), name: 'Fliesen', color: '#6a1b9a', lw: 0.18, lt: 'solid', vis: true, lock: false, print: true }; state.doc.layers.push(L); }
  return L.id;
}
export function newTiles(pts, holes, o) {
  const n = state.doc.ents.filter((x) => x.type === 'tiles').length + 1;
  const e = Object.assign({ type: 'tiles', pts: pts.map(G.clone), holes: holes || [], name: 'Fliesen ' + n, label: true }, TILE_DEFAULTS, o);
  e.dir = o.dir === 'auto' || o.dir === undefined ? autoDir(pts) : +o.dir;
  e.ox = 0; e.oy = 0;
  return e;
}
export class TileTool extends Tool {
  constructor(app) { super(app); this.poly = false; }
  msg() { const o = this.app.opts.tile; return this.poly ? (this.pts.length ? 'Fliesenfläche: weitere Punkte – Enter oder Startpunkt schließt' : 'Fliesenfläche: ersten Punkt wählen') : `Fliesen ${o.tw} × ${o.th}, Fuge ${num(o.f)}: in die Fläche klicken (Raum, Rechteck, Wandansicht …)`; }
  rawClick() { return !this.poly; }
  create(pts, holes) {
    const e = newTiles(pts, holes, this.app.opts.tile); e.layer = ensureTileLayer();
    if (this.app.opts.tile.autoOpt) optimize(e);
    this.app.addEnts([e]); this.app.commit(); C.refreshPanels();
    const L = tileLayout(e); C.toast(`${e.name}: ${fmtNum(L.area / 1e6, 2)} m² · ${L.full} ganze Fliesen, ${L.cut} Zuschnitte`);
  }
  click(p) {
    if (this.poly) { if (this.pts.length > 2 && G.dist(p, this.pts[0]) < this.app.tol()) return this.finish(); this.pts.push(p); return this.update(); }
    const f = G.findFace(this.app.segsAll(), p);
    if (!f) { C.toast('Keine geschlossene Fläche gefunden – „Umriss zeichnen" verwenden'); return; }
    this.create(f.pts, f.holes);
  }
  finish() { if (this.pts.length > 2) this.create(this.pts, []); this.pts = []; this.update(); }
  enter() { if (this.poly && this.pts.length > 2) this.finish(); else super.enter(); }
  chips() {
    const c = [{ t: this.poly ? 'Fläche anklicken' : 'Umriss zeichnen', f: () => { this.poly = !this.poly; this.pts = []; this.update(); } }];
    if (this.poly && this.pts.length) c.push({ t: 'Zurück', f: () => { this.pts.pop(); this.update(); } });
    if (this.poly && this.pts.length > 2) c.push({ t: 'Schließen', f: () => this.finish(), main: true });
    return c;
  }
  preview(B, sc) {
    if (!this.poly || !this.pts.length) return;
    const pts = this.cur ? [...this.pts, this.cur] : this.pts;
    if (pts.length > 2) emit(Object.assign(newTiles(pts, [], this.app.opts.tile), { id: '_tmp', layer: state.doc.cur, label: false }), B, sc);
    else B.stroke(pts, false, { color: '#1e6cff', lw: 0.25, dash: [] });
  }
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v) => String(v).replace('.', ',');
const selO = (name, opts, cur) => `<select data-o="${name}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const fmtOpts = () => FORMATS.map(([a, b]) => [`${a}x${b}`, `${a / 10} × ${b / 10} cm`]);
export function optbarHtml(o) {
  const cur = `${o.tw}x${o.th}`; const known = FORMATS.some(([a, b]) => `${a}x${b}` === cur);
  return `<label class="ob">Format <select data-o="t.fmt">${known ? '' : `<option value="${cur}" selected>${o.tw / 10} × ${o.th / 10} cm</option>`}${fmtOpts().map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('')}<option value="frei">frei …</option></select></label>
    <label class="ob">B <input data-o="t.tw" value="${o.tw}" size="4" inputmode="decimal"></label><label class="ob">H <input data-o="t.th" value="${o.th}" size="4" inputmode="decimal"></label>
    <label class="ob">Fuge ${selO('t.f', [1.5, 2, 3, 4, 5, 6, 8, 10].map((x) => [x, num(x)]), o.f)}</label>
    <label class="ob">Verband ${selO('t.verband', Object.entries(VERBAND).map(([k, v]) => [k, v.label]), o.verband)}</label>
    <label class="ob">${selO('t.orient', [['liegend', 'liegend'], ['stehend', 'stehend']], o.orient)}</label>
    <label class="ob">Start ${selO('t.start', START, o.start)}</label>
    <label class="ob">Richtung ${selO('t.dir', [['auto', 'auto'], [0, '0°'], [90, '90°']], o.dir)}</label>
    <label class="ob chk"><input type="checkbox" data-o="t.autoOpt" ${o.autoOpt ? 'checked' : ''}> optimieren</label>`;
}
export function optbarChange(o, kk, v) {
  if (kk === 'fmt') { if (v !== 'frei') { const [a, b] = v.split('x').map(Number); o.tw = a; o.th = b; } return 'rerender'; }
  if (kk === 'autoOpt') { o.autoOpt = !!v; return; }
  o[kk] = ['tw', 'th', 'f'].includes(kk) ? (parseFloat(String(v).replace(',', '.')) || o[kk]) : v;
  if (kk === 'tw' || kk === 'th') return 'rerender';
}
export function propsHtml(ents, common, row) {
  const e0 = ents[0]; const one = ents.length === 1;
  const sv = (k, opts, isNum) => `<select data-k="${k}" ${isNum ? 'data-num="1"' : ''}>${common(k) === undefined ? '<option value="">– verschieden –</option>' : ''}${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(common(k)) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const inp = (k, ph) => `<input data-k="${k}" data-num="1" value="${common(k) === undefined ? '' : num(common(k))}" inputmode="decimal" ${ph ? `placeholder="${ph}"` : ''}>`;
  let h = `<div class="psec">Fliesenspiegel</div>`;
  if (one) h += row('Bezeichnung', `<input data-k="name" value="${esc(e0.name)}">`);
  h += row('Fliese Breite (mm)', inp('tw')) + row('Fliese Höhe (mm)', inp('th'));
  h += row('Fugenbreite (mm)', inp('f')) + row('Fliesendicke (mm)', inp('td'));
  h += row('Verband', sv('verband', Object.entries(VERBAND).map(([k, v]) => [k, v.label])));
  h += row('Lage', sv('orient', [['liegend', 'liegend (quer)'], ['stehend', 'stehend (hochkant)']]));
  h += row('Ausgangspunkt', sv('start', START));
  h += row('Versatz x / y (mm)', `<div style="display:flex;gap:4px">${inp('ox')}${inp('oy')}</div>`);
  h += row('Verlegerichtung °', inp('dir'));
  h += row('Zuschnitte markieren', `<input type="checkbox" data-k="hi" ${common('hi') !== false ? 'checked' : ''}>`);
  h += `<div class="psec">Massen</div>`;
  h += row('Zuschlag %', `<input data-k="zuschlag" value="${common('zuschlag') === 'auto' || common('zuschlag') === undefined ? 'auto' : num(common('zuschlag'))}" placeholder="auto (10 % / 15 % diagonal)">`);
  h += row('m² je Paket', `<input data-k="pack" data-num="1" value="${+common('pack') ? num(common('pack')) : ''}" inputmode="decimal" placeholder="optional">`);
  h += row('Zahnung Kleber', sv('zahn', [['auto', 'auto'], [4, '4 mm'], [6, '6 mm'], [8, '8 mm'], [10, '10 mm'], [12, '12 mm']]));
  h += row('Sockel aus Fliese', `<input type="checkbox" data-k="sockel" ${common('sockel') ? 'checked' : ''}>`);
  if (common('sockel')) h += row('Sockelhöhe (mm)', inp('sockelH'));
  h += row('Beschriftung', `<input type="checkbox" data-k="label" ${common('label') !== false ? 'checked' : ''}>`);
  if (one) {
    const L = tileLayout(e0);
    h += `<div class="pinfo">${fmtNum(L.area / 1e6, 2)} m² · ${L.full} ganze Fliesen · ${L.cut} Zuschnitte</div>`;
    if (L.narrow) h += `<div class="pinfo warn">⚠ ${L.narrow} Zuschnitt(e) schmaler als ${fmtNum(L.lim, 0)} mm – „Optimieren" oder Ausgangspunkt ändern</div>`;
  }
  h += `<div class="pbtns"><button data-act="tiOpt">Optimieren</button><button data-act="tiRot">Richtung 90°</button><button data-act="tiMass" class="primary">Massenauszug</button></div>`;
  return h;
}
export function propChanged(e, k, v) {
  if (['tw', 'th', 'f', 'td', 'dir', 'sockelH'].includes(k) && !(parseFloat(String(v).replace(',', '.')) >= 0)) return 'handled';
  if (k === 'sockel') { e.sockel = !!v; setTimeout(() => C.refreshPanels(), 0); return 'handled'; }
  if (k === 'zuschlag') { const s = String(v).trim().toLowerCase(); e.zuschlag = (!s || s === 'auto') ? 'auto' : parseFloat(s.replace(',', '.')) || 'auto'; return 'handled'; }
  if (k === 'zahn') { e.zahn = v === 'auto' ? 'auto' : +v; return 'handled'; }
  if (k === 'start') { e.start = v; e.ox = 0; e.oy = 0; e.opt = false; return 'handled'; }
  if (k === 'ox' || k === 'oy') { e.opt = false; return false; }
  if (e.opt && ['tw', 'th', 'f', 'verband', 'orient', 'dir'].includes(k)) {
    e[k] = ['verband', 'orient'].includes(k) ? v : parseFloat(String(v).replace(',', '.'));
    optimize(e); return 'handled';
  }
  return false;
}
export function propAction(act, ents) {
  const tl = ents.filter((e) => e.type === 'tiles');
  if (act === 'tiOpt') { let s = ''; for (const e of tl) { optimize(e); const L = tileLayout(e); s = `${L.cut} Zuschnitte, ${L.narrow} schmal`; } C.app.commit(); C.refreshPanels(); C.toast('Ausgangspunkt optimiert – ' + s); }
  if (act === 'tiRot') { for (const e of tl) { e.dir = ((+e.dir || 0) + 90) % 180; if (e.opt) optimize(e); } C.app.commit(); }
  if (act === 'tiMass') massDialog(tl);
}

export async function massDialog(sel) {
  const all = state.doc.ents.filter((e) => e.type === 'tiles');
  if (!all.length) return C.toast('Noch keine Fliesenfläche (Werkzeug „Fliesen", Taste F)');
  const list = sel && sel.length ? sel : all;
  const res = list.map((e) => ({ e, t: tileTakeoff(e) }));
  const html = res.map(({ e, t }) => `
    <h4>${esc(e.name)} – ${fmtNum(+e.tw, 0)} × ${fmtNum(+e.th, 0)} mm, Fuge ${fmtNum(+e.f, 1)} mm, ${esc(VERBAND[e.verband]?.label || '')}${e.orient === 'stehend' && e.verband !== 'fischgrat' ? ', stehend' : ''}</h4>
    <table class="mtab"><thead><tr><th>Position</th><th class="r">Menge</th><th>Einh.</th><th>Hinweis</th></tr></thead><tbody>
    ${t.rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="r"><b>${r.unit === 'Stk' || r.unit === 'Pakete' ? Math.ceil(r.qty - 1e-9) : fmtNum(r.qty, r.unit === 'kg' ? 1 : 2)}</b></td><td>${r.unit}</td><td class="hint">${esc(r.note || '')}</td></tr>`).join('')}
    </tbody></table>`).join('') + `<p class="hint">Fugenmörtel nach Formel (a + b) / (a · b) × Fugenbreite × Fugentiefe × 1,6. Kleber- und Silikonwerte sind Richtwerte – Herstellerangaben beachten.</p>`;
  const r = await C.dialog(`Fliesen – Massenauszug (${list.length} Fläche${list.length > 1 ? 'n' : ''})`, html, [{ t: 'Schließen' }, { t: 'CSV / Excel', v: 'csv' }, { t: 'Als Tabelle in Zeichnung', v: 'tab', primary: true }]);
  if (!r) return;
  const q = (x) => x.unit === 'Stk' || x.unit === 'Pakete' ? String(Math.ceil(x.qty - 1e-9)) : fmtNum(x.qty, x.unit === 'kg' ? 1 : 2);
  if (r.v === 'csv') {
    const lines = ['Fläche;Position;Menge;Einheit;Hinweis'];
    for (const { e, t } of res) for (const x of t.rows) lines.push([`"${e.name}"`, `"${x.label}"`, q(x), x.unit, `"${x.note || ''}"`].join(';'));
    download((state.doc.name || 'Fliesen').replace(/[^\wäöüÄÖÜß\- ]+/g, '') + '_Fliesen.csv', '﻿' + lines.join('\r\n'), 'text/csv');
  }
  if (r.v === 'tab') {
    const sc = state.doc.sheet.sc; const Lf = C.app.layerFor;
    const cw = [100, 26, 16].map((x) => x * sc); const rh = 6 * sc; const W = cw.reduce((a, b) => a + b, 0);
    const out = []; let y = 0;
    const ln = (a, b, lw) => out.push({ id: nid(), type: 'line', a, b, layer: Lf('L1'), lw, no3d: true });
    const tx = (x, yy, s, al, bold, hh = 2.5) => out.push({ id: nid(), type: 'text', p: { x, y: yy }, text: s, h: hh, angle: 0, align: al, bold, layer: Lf('L4'), no3d: true });
    for (const { e, t } of res.slice().reverse()) {
      const rows = [['Position', 'Menge', 'Einh.'], ...t.rows.map((x) => [x.label, q(x), x.unit])];
      const Ht = rows.length * rh;
      for (let i = 0; i <= rows.length; i++) ln({ x: 0, y: y + Ht - i * rh }, { x: W, y: y + Ht - i * rh }, i <= 1 || i === rows.length ? 0.35 : 0.18);
      let x = 0; ln({ x: 0, y }, { x: 0, y: y + Ht }, 0.35); cw.forEach((w) => { x += w; ln({ x, y }, { x, y: y + Ht }, x === W ? 0.35 : 0.18); });
      rows.forEach((r2, i) => { let cx = 0; r2.forEach((c, j) => { tx(j === 1 ? cx + cw[j] - 1.5 * sc : cx + 1.5 * sc, y + Ht - (i + 1) * rh + 1.8 * sc, c, j === 1 ? 'r' : 'l', i === 0); cx += cw[j]; }); });
      tx(0, y + Ht + 3 * sc, `Fliesen ${e.name}: ${fmtNum(+e.tw, 0)} × ${fmtNum(+e.th, 0)}, Fuge ${fmtNum(+e.f, 1)}, ${VERBAND[e.verband]?.label || ''}`, 'l', true, 3);
      y += Ht + 12 * sc;
    }
    C.setTool(new PlaceTool(C.app, out, 'Fliesentabelle')); C.toast('Tabelle hängt am Cursor – Einfügepunkt wählen');
  }
}
