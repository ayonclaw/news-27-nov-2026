/**
 * news-image-20261127 — a front page for Friday 27 November 2026.
 *
 * One 1024x1024 sheet, drawn pixel by pixel: the date runs as the largest type on the page, a
 * lead panel carries the Kuwait drone strike over a line-drawn illustration, and five briefs run
 * down the right-hand column under their region kickers. Nothing is loaded but the two subsetted
 * DejaVu faces in assets/, which are parsed here (table directory, cmap, loca/glyf, hmtx), their
 * quadratic contours flattened to polygons and filled by a nonzero-winding scanline pass on a
 * surface drawn three times over and box filtered down. The PNG is built by hand with zlib.
 *
 * Node 22 standard library only. No packages, no canvas, no network, no system fonts.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGE = 1024;
const SS = 3; // supersampling factor
const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

type Rgb = [number, number, number];

const GROUND: Rgb = [11, 17, 19]; // deep charcoal
const INK: Rgb = [241, 239, 231]; // newsprint white
const TEAL: Rgb = [54, 173, 164]; // the single cool accent
const DEEP: Rgb = [16, 47, 49]; // illustration ground
const MUTED: Rgb = [144, 156, 156];
const DIM: Rgb = [86, 99, 100];
const HAIR: Rgb = [42, 54, 56];

/* ------------------------------------------------------------------ outlines */

type Node = { x: number; y: number; on: boolean };

/** A TrueType face read straight out of the sfnt container. */
class Face {
  data: Buffer;
  upm = 2048;
  total = 0;
  lo: number[] = [];
  glyf = 0;
  adv: number[] = [];
  map = new Map<number, number>();
  cache = new Map<number, number[][]>();

  constructor(file: string) {
    this.data = readFileSync(join(ROOT, 'assets', file));
    const b = this.data;
    const dir = new Map<string, number>();
    const tables = b.readUInt16BE(4);
    for (let i = 0; i < tables; i++) {
      const rec = 12 + i * 16;
      dir.set(b.toString('latin1', rec, rec + 4), b.readUInt32BE(rec + 8));
    }
    const at = (tag: string): number => {
      const off = dir.get(tag);
      if (off === undefined) throw new Error(`${file}: no ${tag} table`);
      return off;
    };
    this.upm = b.readUInt16BE(at('head') + 18);
    this.total = b.readUInt16BE(at('maxp') + 4);
    this.glyf = at('glyf');

    const wide = b.readInt16BE(at('head') + 50) === 1;
    const locaAt = at('loca');
    for (let g = 0; g <= this.total; g++) {
      this.lo.push(wide ? b.readUInt32BE(locaAt + g * 4) : b.readUInt16BE(locaAt + g * 2) * 2);
    }

    const metrics = b.readUInt16BE(at('hhea') + 34);
    const hmtxAt = at('hmtx');
    let last = 0;
    for (let g = 0; g < this.total; g++) {
      if (g < metrics) last = b.readUInt16BE(hmtxAt + g * 4);
      this.adv.push(last);
    }

    this.readCmap(at('cmap'));
  }

  private readCmap(at: number): void {
    const b = this.data;
    const count = b.readUInt16BE(at + 2);
    let best = 0;
    let score = -1;
    for (let i = 0; i < count; i++) {
      const rec = at + 4 + i * 8;
      const platform = b.readUInt16BE(rec);
      const encoding = b.readUInt16BE(rec + 2);
      const sub = at + b.readUInt32BE(rec + 4);
      const form = b.readUInt16BE(sub);
      let s = -1;
      if (form === 12) s = platform === 3 && encoding === 10 ? 4 : 3;
      else if (form === 4) s = platform === 3 && encoding === 1 ? 2 : platform === 0 ? 1 : 0;
      if (s > score) {
        score = s;
        best = sub;
      }
    }
    if (!best) return;
    if (b.readUInt16BE(best) === 12) {
      const groups = b.readUInt32BE(best + 12);
      for (let g = 0; g < groups; g++) {
        const p = best + 16 + g * 12;
        const first = b.readUInt32BE(p);
        const last = b.readUInt32BE(p + 4);
        const base = b.readUInt32BE(p + 8);
        for (let cp = first; cp <= last && cp < 0x10000; cp++) this.map.set(cp, base + (cp - first));
      }
      return;
    }
    const segs = b.readUInt16BE(best + 6) / 2;
    const ends = best + 14;
    const starts = ends + segs * 2 + 2;
    const deltas = starts + segs * 2;
    const ranges = deltas + segs * 2;
    for (let s = 0; s < segs; s++) {
      const end = b.readUInt16BE(ends + s * 2);
      const start = b.readUInt16BE(starts + s * 2);
      const delta = b.readInt16BE(deltas + s * 2);
      const slot = ranges + s * 2;
      const offset = b.readUInt16BE(slot);
      for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
        let gid = offset === 0 ? (cp + delta) & 0xffff : b.readUInt16BE(slot + offset + (cp - start) * 2);
        if (offset !== 0 && gid !== 0) gid = (gid + delta) & 0xffff;
        if (gid !== 0) this.map.set(cp, gid);
      }
    }
  }

  gid(ch: string): number {
    return this.map.get(ch.codePointAt(0) ?? 32) ?? 0;
  }

  advance(gid: number): number {
    return this.adv[gid] ?? 0;
  }

  /** Contours of one glyph in font units, y up, composites resolved. */
  contours(gid: number, depth = 0): Node[][] {
    const from = this.lo[gid] ?? 0;
    const to = this.lo[gid + 1] ?? from;
    if (to <= from || depth > 4) return [];
    return this.decode(this.glyf + from, depth);
  }

  private decode(at: number, depth: number): Node[][] {
    const b = this.data;
    const rings = b.readInt16BE(at);
    if (rings < 0) return this.parts(at, depth);
    if (rings === 0) return [];
    const ends: number[] = [];
    for (let i = 0; i < rings; i++) ends.push(b.readUInt16BE(at + 10 + i * 2));
    let p = at + 10 + rings * 2;
    p += 2 + b.readUInt16BE(p);
    const n = ends[rings - 1] + 1;
    const flags: number[] = [];
    while (flags.length < n) {
      const f = b[p++];
      flags.push(f);
      if (f & 8) {
        let run = b[p++];
        while (run-- > 0) flags.push(f);
      }
    }
    const xs = new Array<number>(n);
    const ys = new Array<number>(n);
    let v = 0;
    for (let i = 0; i < n; i++) {
      const f = flags[i];
      if (f & 2) v += f & 16 ? b[p++] : -b[p++];
      else if (!(f & 16)) {
        v += b.readInt16BE(p);
        p += 2;
      }
      xs[i] = v;
    }
    v = 0;
    for (let i = 0; i < n; i++) {
      const f = flags[i];
      if (f & 4) v += f & 32 ? b[p++] : -b[p++];
      else if (!(f & 32)) {
        v += b.readInt16BE(p);
        p += 2;
      }
      ys[i] = v;
    }
    const out: Node[][] = [];
    let from = 0;
    for (const end of ends) {
      const ring: Node[] = [];
      for (let i = from; i <= end; i++) ring.push({ x: xs[i], y: ys[i], on: (flags[i] & 1) === 1 });
      out.push(ring);
      from = end + 1;
    }
    return out;
  }

  private parts(at: number, depth: number): Node[][] {
    const b = this.data;
    let p = at + 10;
    const out: Node[][] = [];
    for (let guard = 0; guard < 32; guard++) {
      const flags = b.readUInt16BE(p);
      const child = b.readUInt16BE(p + 2);
      p += 4;
      let dx = 0;
      let dy = 0;
      if (flags & 1) {
        dx = b.readInt16BE(p);
        dy = b.readInt16BE(p + 2);
        p += 4;
      } else {
        dx = b.readInt8(p);
        dy = b.readInt8(p + 1);
        p += 2;
      }
      let sx = 1;
      let sy = 1;
      let shear = 0;
      if (flags & 8) {
        sx = sy = b.readInt16BE(p) / 16384;
        p += 2;
      } else if (flags & 64) {
        sx = b.readInt16BE(p) / 16384;
        sy = b.readInt16BE(p + 2) / 16384;
        p += 4;
      } else if (flags & 128) {
        sx = b.readInt16BE(p) / 16384;
        shear = b.readInt16BE(p + 2) / 16384;
        sy = b.readInt16BE(p + 4) / 16384;
        p += 8;
      }
      for (const ring of this.contours(child, depth + 1)) {
        out.push(ring.map((q) => ({ x: q.x * sx + q.y * shear + dx, y: q.y * sy + dy, on: q.on })));
      }
      if (!(flags & 32)) break;
    }
    return out;
  }

  /** One glyph as closed polygons in font units (y up), quadratics flattened. */
  polygons(gid: number, steps = 7): number[][] {
    const cached = this.cache.get(gid);
    if (cached) return cached;
    const built: number[][] = [];
    for (const raw of this.contours(gid)) {
      const flat = flatten(raw, steps);
      if (flat.length >= 6) built.push(flat);
    }
    this.cache.set(gid, built);
    return built;
  }
}

/** Turns one TrueType contour into a closed polyline (font units, y up). */
function flatten(ring: Node[], steps: number): number[] {
  const pts = ring.slice();
  if (pts.length < 2) return [];
  if (!pts.some((q) => q.on)) {
    const a = pts[pts.length - 1];
    const b = pts[0];
    pts.unshift({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  }
  let start = 0;
  while (start < pts.length && !pts[start].on) start++;
  if (start >= pts.length) return [];
  const order = pts.slice(start).concat(pts.slice(0, start));
  const out: number[] = [order[0].x, order[0].y];
  let i = 1;
  let cur = order[0];
  let guard = 0;
  while (i <= order.length && guard++ < 512) {
    const q = order[i % order.length];
    if (q.on) {
      out.push(q.x, q.y);
      cur = q;
      i++;
      continue;
    }
    const after = order[(i + 1) % order.length];
    const end = after.on ? after : { x: (q.x + after.x) / 2, y: (q.y + after.y) / 2, on: true };
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const u = 1 - t;
      out.push(u * u * cur.x + 2 * u * t * q.x + t * t * end.x, u * u * cur.y + 2 * u * t * q.y + t * t * end.y);
    }
    cur = end;
    i += after.on ? 2 : 1;
  }
  return out;
}

/* ------------------------------------------------------------------ raster */

/** An RGB surface; fill() is a nonzero-winding scanline pass in device pixels. */
class Sheet {
  w: number;
  h: number;
  buf: Uint8Array;
  clip: [number, number, number, number] | null = null;

  constructor(w: number, h: number, bg: Rgb) {
    this.w = w;
    this.h = h;
    this.buf = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      this.buf[i * 3] = bg[0];
      this.buf[i * 3 + 1] = bg[1];
      this.buf[i * 3 + 2] = bg[2];
    }
  }

  fill(poly: number[], color: Rgb): void {
    const n = poly.length >> 1;
    if (n < 3) return;
    let top = Infinity;
    let bottom = -Infinity;
    for (let i = 1; i < poly.length; i += 2) {
      if (poly[i] < top) top = poly[i];
      if (poly[i] > bottom) bottom = poly[i];
    }
    let rowFrom = Math.max(0, Math.floor(top));
    let rowTo = Math.min(this.h - 1, Math.ceil(bottom));
    let xLow = 0;
    let xHigh = this.w - 1;
    if (this.clip) {
      rowFrom = Math.max(rowFrom, Math.floor(this.clip[1]));
      rowTo = Math.min(rowTo, Math.ceil(this.clip[3]));
      xLow = Math.max(xLow, Math.floor(this.clip[0]));
      xHigh = Math.min(xHigh, Math.ceil(this.clip[2]));
    }
    if (rowTo < rowFrom) return;

    const cut: number[] = [];
    const dir: number[] = [];
    for (let y = rowFrom; y <= rowTo; y++) {
      const sy = y + 0.5;
      cut.length = 0;
      dir.length = 0;
      for (let i = 0; i < n; i++) {
        const j = i + 1 === n ? 0 : i + 1;
        const ay = poly[i * 2 + 1];
        const by = poly[j * 2 + 1];
        if (ay === by) continue;
        if (ay <= sy === by <= sy) continue;
        const ax = poly[i * 2];
        cut.push(ax + ((sy - ay) / (by - ay)) * (poly[j * 2] - ax));
        dir.push(by > ay ? 1 : -1);
      }
      const m = cut.length;
      if (m < 2) continue;
      for (let i = 1; i < m; i++) {
        const x = cut[i];
        const d = dir[i];
        let k = i - 1;
        while (k >= 0 && cut[k] > x) {
          cut[k + 1] = cut[k];
          dir[k + 1] = dir[k];
          k--;
        }
        cut[k + 1] = x;
        dir[k + 1] = d;
      }
      let wind = 0;
      let left = 0;
      for (let i = 0; i < m; i++) {
        const was = wind;
        wind += dir[i];
        if (was === 0 && wind !== 0) left = cut[i];
        else if (was !== 0 && wind === 0) {
          const xa = Math.max(xLow, Math.ceil(left - 0.5));
          const xb = Math.min(xHigh, Math.floor(cut[i] - 0.5));
          if (xb < xa) continue;
          const row = y * this.w * 3;
          for (let x = xa; x <= xb; x++) {
            const o = row + x * 3;
            this.buf[o] = color[0];
            this.buf[o + 1] = color[1];
            this.buf[o + 2] = color[2];
          }
        }
      }
    }
  }

  /** Box filter down by n; returns a fresh sheet. */
  shrink(n: number): Sheet {
    const w = Math.floor(this.w / n);
    const h = Math.floor(this.h / n);
    const out = new Sheet(w, h, GROUND);
    const area = n * n;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < n; dy++) {
          const row = (y * n + dy) * this.w;
          for (let dx = 0; dx < n; dx++) {
            const o = (row + x * n + dx) * 3;
            r += this.buf[o];
            g += this.buf[o + 1];
            b += this.buf[o + 2];
          }
        }
        const o = (y * w + x) * 3;
        out.buf[o] = Math.round(r / area);
        out.buf[o + 1] = Math.round(g / area);
        out.buf[o + 2] = Math.round(b / area);
      }
    }
    return out;
  }
}

/* ------------------------------------------------------------------ drawing, in page pixels */

const sheet = new Sheet(PAGE * SS, PAGE * SS, GROUND);
const dev = (v: number) => v * SS;

function shape(pts: number[], color: Rgb): void {
  const d = new Array<number>(pts.length);
  for (let i = 0; i < pts.length; i++) d[i] = pts[i] * SS;
  sheet.fill(d, color);
}

function box(x: number, y: number, w: number, h: number, color: Rgb): void {
  shape([x, y, x + w, y, x + w, y + h, x, y + h], color);
}

function dot(x: number, y: number, r: number, color: Rgb): void {
  const pts: number[] = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    pts.push(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  shape(pts, color);
}

/** Thick segment with a round cap at each end. */
function tick(ax: number, ay: number, bx: number, by: number, weight: number, color: Rgb): void {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 0.01) {
    dot(ax, ay, weight / 2, color);
    return;
  }
  const nx = (-(by - ay) / len) * (weight / 2);
  const ny = ((bx - ax) / len) * (weight / 2);
  shape([ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny], color);
  dot(ax, ay, weight / 2, color);
  dot(bx, by, weight / 2, color);
}

function path(pts: number[][], weight: number, color: Rgb): void {
  for (let i = 0; i + 1 < pts.length; i++) tick(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], weight, color);
}

function arc(
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
  weight: number,
  color: Rgb,
  steps = 40,
): void {
  const pts: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = from + ((to - from) * i) / steps;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  path(pts, weight, color);
}

function dashed(ax: number, ay: number, bx: number, by: number, weight: number, on: number, off: number, color: Rgb): void {
  const len = Math.hypot(bx - ax, by - ay);
  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  for (let s = 0; s < len; s += on + off) {
    const e = Math.min(len, s + on);
    tick(ax + ux * s, ay + uy * s, ax + ux * e, ay + uy * e, weight, color);
  }
}

/* ------------------------------------------------------------------ type */

const CAP = 0.729; // cap height / em, DejaVu
const DESC = 0.212;

class Pen {
  face: Face;
  size: number;
  track: number;

  constructor(face: Face, size: number, track = 0) {
    this.face = face;
    this.size = size;
    this.track = track;
  }

  width(text: string): number {
    const k = this.size / this.face.upm;
    let total = 0;
    for (const ch of text) total += this.face.advance(this.face.gid(ch)) * k;
    return total + Math.max(0, [...text].length - 1) * this.track;
  }

  /** Draws one line, left edge at x, baseline at y; returns the final cursor. */
  draw(text: string, x: number, baseline: number, color: Rgb): number {
    const k = this.size / this.face.upm;
    let cursor = x;
    const chars = [...text];
    for (let c = 0; c < chars.length; c++) {
      const gid = this.face.gid(chars[c]);
      for (const poly of this.face.polygons(gid)) {
        const moved = new Array<number>(poly.length);
        for (let i = 0; i < poly.length; i += 2) {
          moved[i] = dev(cursor + poly[i] * k);
          moved[i + 1] = dev(baseline - poly[i + 1] * k);
        }
        sheet.fill(moved, color);
      }
      cursor += this.face.advance(gid) * k + this.track;
    }
    return cursor - this.track;
  }

  /** Greedy word wrap; a word longer than the measure is left whole. */
  wrap(text: string, measure: number): string[] {
    const rows: string[] = [];
    let row = '';
    for (const word of text.split(' ')) {
      const probe = row ? `${row} ${word}` : word;
      if (!row || this.width(probe) <= measure) row = probe;
      else {
        rows.push(row);
        row = word;
      }
    }
    if (row) rows.push(row);
    return rows;
  }
}

const bold = new Face('DejaVuSans-Bold.ttf');
const book = new Face('DejaVuSans.ttf');

/* ------------------------------------------------------------------ layout audit */

type Mark = {
  id: string;
  kind: 'text' | 'art';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  bound?: [number, number, number, number];
};

const marks: Mark[] = [];

/** Draws one line of type and records its ink box for the collision audit. */
function typeset(
  id: string,
  pen: Pen,
  text: string,
  x: number,
  baseline: number,
  color: Rgb,
  bound?: [number, number, number, number],
): number {
  const w = pen.width(text);
  marks.push({
    id,
    kind: 'text',
    x0: x,
    y0: baseline - pen.size * CAP,
    x1: x + w,
    y1: baseline + (/[gjpqy,;]/.test(text) ? pen.size * DESC : pen.size * 0.08),
    bound,
  });
  return pen.draw(text, x, baseline, color);
}

/* ------------------------------------------------------------------ page constants */

const M = 44;
const EDGE = PAGE - M;
const LEAD_X = M;
const LEAD_W = 560;
const BRIEF_X = 632;
const BRIEF_W = EDGE - BRIEF_X;
const TOP = 306;

/* ------------------------------------------------------------------ masthead */

box(0, 0, PAGE, 6, TEAL);

const small = new Pen(bold, 10.5, 2.3);
const left = 'GLOBAL EDITION   /   NO. 331';
typeset('m-left', small, left, M, 46, MUTED, [M, 16, PAGE - M, 60]);
const right = 'REPORTS TO 23:59 UTC';
typeset('m-right', small, right, EDGE - small.width(right), 46, MUTED, [M, 16, PAGE - M, 60]);

// the date: the largest type on the sheet
const dateSize = (() => {
  const probe = new Pen(bold, 100, 0.4);
  while (probe.size > 62 && probe.width('NOVEMBER 2026') > EDGE - M) probe.size -= 1;
  return probe.size;
})();
const date = new Pen(bold, dateSize, 0.4);
typeset('date-1', date, 'FRIDAY 27', M, 152, INK, [M, 66, EDGE, 168]);
typeset('date-2', date, 'NOVEMBER 2026', M, 152 + dateSize * 1.02, INK, [M, 168, EDGE, 280]);

// double rule under the date
box(M, 282, EDGE - M, 3, INK);
box(M, 288, EDGE - M, 1, TEAL);

/* ------------------------------------------------------------------ lead */

const leadKick = new Pen(bold, 11.5, 2.1);
box(LEAD_X, 313, 7, 7, TEAL);
typeset('lead-kicker', leadKick, 'MIDDLE EAST / WAR', LEAD_X + 17, 323, TEAL, [LEAD_X, 306, LEAD_X + LEAD_W, 332]);
tick(LEAD_X + 17 + leadKick.width('MIDDLE EAST / WAR') + 12, 319, LEAD_X + LEAD_W, 319, 1, HAIR);

const leadSize = (() => {
  const probe = new Pen(bold, 46, 0.2);
  while (probe.size > 34 && probe.wrap('Drone kills two Italians in Kuwait', LEAD_W - 6).length > 2) probe.size -= 1;
  return probe.size;
})();
const leadHead = new Pen(bold, leadSize, 0.2);
leadHead
  .wrap('Drone kills two Italians in Kuwait', LEAD_W - 6)
  .forEach((row, i) => {
    typeset(`lead-h${i}`, leadHead, row, LEAD_X, 384 + i * leadSize * 1.09, INK, [LEAD_X, 336, LEAD_X + LEAD_W, 456]);
  });

box(LEAD_X, 456, LEAD_W, 1, HAIR);

/* illustration: a drone swarm closing on a struck mast, all line work */
const ART = { x: LEAD_X, y: 466, w: LEAD_W, h: 244 };
box(ART.x, ART.y, ART.w, ART.h, DEEP);
marks.push({ id: 'art-lead', kind: 'art', x0: ART.x, y0: ART.y, x1: ART.x + ART.w, y1: ART.y + ART.h });
sheet.clip = [dev(ART.x), dev(ART.y), dev(ART.x + ART.w), dev(ART.y + ART.h)];

const ground = ART.y + ART.h - 30; // 680
const mastX = ART.x + 428; // 472
const mastTop = ART.y + 66; // 532
const halfBase = 32;
const halfTop = 15;

// the ground: a lighter band, its line, and hatching
box(ART.x, ground, ART.w, ART.y + ART.h - ground, [22, 60, 62]);
tick(ART.x + 18, ground, ART.x + ART.w - 18, ground, 2.6, INK);
for (let i = 0; i < 10; i++) {
  const x = ART.x + 40 + i * 52;
  tick(x, ground + 9, x + 14, ground + 9, 1.6, HAIR);
}

// the facility: a low block left of the mast
tick(ART.x + 280, ground, ART.x + 280, ground - 38, 2.6, INK);
tick(ART.x + 280, ground - 38, ART.x + 336, ground - 38, 2.6, INK);
tick(ART.x + 336, ground - 38, ART.x + 336, ground, 2.6, INK);
for (let i = 0; i < 3; i++) tick(ART.x + 290 + i * 15, ground - 26, ART.x + 290 + i * 15, ground - 12, 2, TEAL);

// the mast, struck
path(
  [
    [mastX - halfBase, ground],
    [mastX - halfTop, mastTop],
    [mastX + halfTop, mastTop],
    [mastX + halfBase, ground],
  ],
  4,
  INK,
);
tick(mastX - halfTop, mastTop, mastX + halfTop, mastTop, 4, INK);
for (let i = 0; i < 4; i++) {
  const t0 = i / 4;
  const t1 = (i + 1) / 4;
  const y0 = ground + (mastTop - ground) * t0;
  const y1 = ground + (mastTop - ground) * t1;
  const w0 = halfBase + (halfTop - halfBase) * t0;
  const w1 = halfBase + (halfTop - halfBase) * t1;
  tick(mastX - w0, y0, mastX + w1, y1, 2.2, INK);
  tick(mastX + w0, y0, mastX - w1, y1, 2.2, INK);
}
// the broken mast head
tick(mastX, mastTop, mastX, mastTop - 24, 3, INK);
tick(mastX, mastTop - 24, mastX + 11, mastTop - 35, 3, INK);
tick(mastX, mastTop - 24, mastX - 13, mastTop - 36, 3, INK);

// the blast
const blast = { x: mastX + 1, y: mastTop - 28 };
for (let i = 0; i < 12; i++) {
  const a = (i / 12) * Math.PI * 2 + 0.26;
  const r0 = i % 2 === 0 ? 9 : 5;
  const r1 = i % 2 === 0 ? 30 : 19;
  tick(blast.x + Math.cos(a) * r0, blast.y + Math.sin(a) * r0, blast.x + Math.cos(a) * r1, blast.y + Math.sin(a) * r1, 2.6, INK);
}
arc(blast.x, blast.y, 40, -0.6, -0.08, 2.4, TEAL);
arc(blast.x, blast.y, 56, -0.6, -0.1, 2, TEAL);

// smoke leaning away from the blast
for (let i = 0; i < 3; i++) {
  const pts: number[][] = [];
  for (let s = 0; s <= 10; s++) pts.push([blast.x + 40 + s * 8, blast.y - 8 - i * 9 + Math.sin(s * 0.80 + i) * 3.2 - s * 0.3]);
  path(pts, 2.2, MUTED);
}

// delta drones, nose toward the mast, wings swept back
const DRONE: Rgb = [66, 106, 104];
function drone(cx: number, cy: number, k: number): void {
  const pts: number[][] = [
    [24 * k, 0],
    [-6 * k, -13 * k],
    [-1 * k, -3 * k],
    [-14 * k, 0],
    [-1 * k, 3 * k],
    [-6 * k, 13 * k],
  ];
  const flat: number[] = [];
  for (const [x, y] of pts) flat.push(cx + x, cy + y);
  shape(flat, DRONE);
  path([...pts.map(([x, y]) => [cx + x, cy + y]), [cx + pts[0][0], cy + pts[0][1]]], 2.8, INK);
  tick(cx + 18 * k, cy, cx - 10 * k, cy, 1.8, INK);
  dot(cx + 20 * k, cy, 2.4 * k, TEAL);
}
drone(ART.x + 168, ART.y + 98, 1.6);
drone(ART.x + 268, ART.y + 162, 1.05);
drone(ART.x + 112, ART.y + 190, 0.7);

// their trails
for (const [x, y, n] of [
  [ART.x + 116, ART.y + 98, 4],
  [ART.x + 224, ART.y + 162, 3],
  [ART.x + 84, ART.y + 190, 2],
]) {
  for (let i = 0; i < n; i++) {
    const dx = x - i * 18;
    tick(dx, y + i * 1.6, dx - 11, y + i * 1.6, 2.2, MUTED);
  }
}

// interception: dashes from the leading drone toward the blast, cut short mid-air
const from = { x: ART.x + 208, y: ART.y + 96 };
const aim = { x: blast.x - 14, y: blast.y + 16 };
dashed(from.x, from.y, aim.x, aim.y, 2.4, 11, 9, TEAL);
const hit = { x: from.x + (aim.x - from.x) * 0.6, y: from.y + (aim.y - from.y) * 0.6 };
tick(hit.x - 12, hit.y - 12, hit.x + 12, hit.y + 12, 3, TEAL);
tick(hit.x - 12, hit.y + 12, hit.x + 12, hit.y - 12, 3, TEAL);
arc(hit.x, hit.y, 25, 0, Math.PI * 2, 2.2, TEAL, 44);

// a sweep of radar off the tower
arc(mastX, blast.y, 84, -2.1, -1.25, 1.8, DIM);
arc(mastX, blast.y, 108, -2.15, -1.2, 1.8, DIM);

sheet.clip = null;

/* the count, reversed out of the accent */
const bandY = 722;
const bandH = 56;
box(LEAD_X, bandY, LEAD_W, bandH, TEAL);
const statBig = new Pen(bold, 24, 0.6);
typeset('stat-a', statBig, '2 DEAD', LEAD_X + 22, bandY + 36, GROUND, [LEAD_X, bandY, LEAD_X + 200, bandY + bandH]);
typeset('stat-b', statBig, '2 WOUNDED', LEAD_X + 210, bandY + 36, GROUND, [LEAD_X + 200, bandY, LEAD_X + 400, bandY + bandH]);
box(LEAD_X + 200, bandY + 14, 1, bandH - 28, GROUND);
const statNote = new Pen(bold, 8.6, 1.1);
const noteA = 'ITALIAN TECHNICIANS';
const noteB = 'OF RHEINMETALL, KUWAIT';
const noteEdge = LEAD_X + LEAD_W - 20;
typeset('stat-c', statNote, noteA, noteEdge - statNote.width(noteA), bandY + 24, GROUND, [LEAD_X + 380, bandY + 2, LEAD_X + LEAD_W, bandY + bandH]);
typeset('stat-d', statNote, noteB, noteEdge - statNote.width(noteB), bandY + 37, GROUND, [LEAD_X + 380, bandY + 2, LEAD_X + LEAD_W, bandY + bandH]);

/* the lead's body copy */
const body = new Pen(book, 17, 0.1);
const bodyText =
  'Iranian drones aimed at a strategic facility were intercepted over Kuwait. Two Italian ' +
  'technicians of the German defence firm Rheinmetall were killed, and a Kuwaiti and a Pakistani ' +
  'were wounded. Tehran denies military involvement; Italy and Kuwait blame Iran.';
body.wrap(bodyText, LEAD_W - 6).forEach((row, i) => {
  typeset(`lead-b${i}`, body, row, LEAD_X, 806 + i * 25.5, INK, [LEAD_X, 790, LEAD_X + LEAD_W, 952]);
});

/* ------------------------------------------------------------------ briefs */

type Brief = { kick: string; head: string; detail: string; icon: string };

const briefs: Brief[] = [
  {
    kick: 'EUROPE / WAR',
    head: 'Ballistic missiles hit Kyiv again',
    detail: 'Strikes hit a shopping centre and two buildings in Kyiv; seven hurt, three killed in Kharkiv.',
    icon: 'city',
  },
  {
    kick: 'MIDDLE EAST / ENERGY',
    head: "Houthis hit Aramco's Jazan refinery",
    detail: 'A Nepali worker died and operations halted; Brent settled at $96.57, its highest since 6 Nov.',
    icon: 'barrel',
  },
  {
    kick: 'NORTH AMERICA / WEATHER',
    head: "Nor'easter blacks out 900,000",
    detail: "Storm cut power on the US East Coast and grounded flights; the Macy's parade postponed.",
    icon: 'pylon',
  },
  {
    kick: 'AFRICA / SECURITY',
    head: '13 soldiers killed in Niger',
    detail: 'An attack on a National Guard compound at Sanam, near the Mali border, also wounded 20.',
    icon: 'helmet',
  },
  {
    kick: 'EUROPE / POLITICS',
    head: 'EU summit stalls on Ukraine loan',
    detail: 'Split over a EUR 45BN loan and EUR 1.6TN budget; the Bank of England eased capital rules.',
    icon: 'glass',
  },
];

/* the five brief marks, 22x22, line work at weight 1.4-1.8 */
const glyphs: Record<string, (x: number, y: number) => void> = {
  city: (x, y) => {
    tick(x + 2, y + 21, x + 20, y + 21, 1.6, INK);
    path([[x + 3.5, y + 21], [x + 11, y + 12.5], [x + 18.5, y + 21]], 1.8, INK);
    for (let i = 0; i < 3; i++) tick(x + 5.5 + i * 5.5, y + 2, x + 3 + i * 5.5, y + 8, 1.5, TEAL);
  },
  barrel: (x, y) => {
    tick(x + 4, y + 8, x + 4, y + 21, 1.6, INK);
    tick(x + 18, y + 8, x + 18, y + 21, 1.6, INK);
    arc(x + 11, y + 8, 7, Math.PI, 2 * Math.PI, 1.6, INK, 20);
    arc(x + 11, y + 21, 7, 0, Math.PI, 1.6, INK, 20);
    tick(x + 4, y + 14, x + 18, y + 14, 1.2, INK);
    path([[x + 11, y + 7], [x + 8, y + 3], [x + 12, y + 1], [x + 14, y + 4]], 1.4, TEAL);
  },
  pylon: (x, y) => {
    tick(x + 11, y + 2, x + 3, y + 21, 1.6, INK);
    tick(x + 11, y + 2, x + 19, y + 21, 1.6, INK);
    tick(x + 5.5, y + 14, x + 16.5, y + 14, 1.3, INK);
    tick(x + 2, y + 21, x + 20, y + 21, 1.6, INK);
    tick(x + 7.5, y + 8, x + 14.5, y + 14, 1, INK);
    path([[x + 15, y + 9], [x + 11, y + 14], [x + 14, y + 14], [x + 10, y + 19]], 1.5, TEAL);
  },
  helmet: (x, y) => {
    arc(x + 11, y + 13, 8.2, Math.PI, 2 * Math.PI, 1.8, INK, 22);
    tick(x + 2, y + 13, x + 20, y + 13, 1.8, INK);
    path([[x + 6, y + 14], [x + 6.5, y + 20], [x + 15.5, y + 20], [x + 16, y + 14]], 1.3, TEAL);
  },
  glass: (x, y) => {
    tick(x + 3, y + 2, x + 19, y + 2, 1.8, INK);
    tick(x + 3, y + 21, x + 19, y + 21, 1.8, INK);
    tick(x + 4.5, y + 3.5, x + 17.5, y + 19.5, 1.3, INK);
    tick(x + 17.5, y + 3.5, x + 4.5, y + 19.5, 1.3, INK);
    tick(x + 8, y + 12, x + 14, y + 12, 1.5, TEAL);
  },
};

const briefKick = new Pen(bold, 9.6, 1.75);
const briefBody = new Pen(book, 13, 0.05);

briefs.forEach((b, i) => {
  const top = TOP + i * 130;
  if (i > 0) box(BRIEF_X, top - 12, BRIEF_W, 1, HAIR);

  typeset(`b${i}-kick`, briefKick, b.kick, BRIEF_X, top + 14, TEAL, [BRIEF_X, top, BRIEF_X + BRIEF_W - 26, top + 22]);

  const markX = BRIEF_X + BRIEF_W - 24;
  glyphs[b.icon](markX, top - 2);
  marks.push({ id: `b${i}-icon`, kind: 'art', x0: markX - 2, y0: top - 4, x1: markX + 24, y1: top + 22 });

  const headFit = (() => {
    let size = 23;
    while (size > 18 && new Pen(bold, size, 0.15).wrap(b.head, BRIEF_W).length > 2) size -= 1;
    const pen = new Pen(bold, size, 0.15);
    return { pen, rows: pen.wrap(b.head, BRIEF_W) };
  })();
  headFit.rows.forEach((row, r) => {
    typeset(`b${i}-h${r}`, headFit.pen, row, BRIEF_X, top + 42 + r * headFit.pen.size * 1.13, INK, [
      BRIEF_X,
      top + 24,
      BRIEF_X + BRIEF_W,
      top + 76,
    ]);
  });

  const bodyFit = (() => {
    let size = 13;
    while (size > 11 && new Pen(book, size, 0.05).wrap(b.detail, BRIEF_W - 8).length > 2) size -= 0.4;
    const pen = new Pen(book, size, 0.05);
    return { pen, rows: pen.wrap(b.detail, BRIEF_W - 8) };
  })();
  console.log(
    `brief ${i + 1}: head ${headFit.pen.size}px/${headFit.rows.length} rows, detail ${bodyFit.pen.size.toFixed(1)}px/${bodyFit.rows.length} rows, widest ${Math.max(...bodyFit.rows.map((r) => bodyFit.pen.width(r))).toFixed(1)}/${BRIEF_W}`,
  );
  bodyFit.rows.forEach((row, r) => {
    typeset(`b${i}-d${r}`, bodyFit.pen, row, BRIEF_X, top + 91 + r * (bodyFit.pen.size + 3.7), MUTED, [
      BRIEF_X,
      top + 80,
      BRIEF_X + BRIEF_W,
      top + 124,
    ]);
  });
});

/* ------------------------------------------------------------------ footer */

box(M, 968, EDGE - M, 1, HAIR);
const foot = new Pen(bold, 9, 1.5);
typeset('foot-l', foot, 'WIRE REPORTS OF FRIDAY 27 NOVEMBER 2026   /   KUWAIT, KYIV, JAZAN, SANAM, BRUSSELS', M, 994, DIM, [M, 972, EDGE, 1010]);
const footR = 'SIX STORIES / ONE SHEET';
typeset('foot-r', foot, footR, EDGE - foot.width(footR), 994, TEAL, [M, 972, EDGE, 1010]);

/* ------------------------------------------------------------------ audit */

function audit(): void {
  let problems = 0;
  for (let i = 0; i < marks.length; i++) {
    for (let j = i + 1; j < marks.length; j++) {
      const a = marks[i];
      const b = marks[j];
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (w > 0.6 && h > 0.6) {
        problems++;
        console.log(`clash: ${a.id} vs ${b.id} (${w.toFixed(1)} x ${h.toFixed(1)})`);
      }
    }
    const m = marks[i];
    if (m.x0 < 0 || m.y0 < 0 || m.x1 > PAGE || m.y1 > PAGE) {
      problems++;
      console.log(`off page: ${m.id}`);
    }
    if (m.bound && (m.x0 < m.bound[0] - 0.01 || m.y0 < m.bound[1] - 0.01 || m.x1 > m.bound[2] + 0.01 || m.y1 > m.bound[3] + 0.01)) {
      problems++;
      console.log(`outside column: ${m.id} [${m.x0.toFixed(1)},${m.y0.toFixed(1)},${m.x1.toFixed(1)},${m.y1.toFixed(1)}] vs [${m.bound.join(',')}]`);
    }
  }
  console.log(`audit: ${marks.length} marks, ${problems} problems`);
  if (problems) throw new Error('layout audit failed');
}

console.log(`type: date ${dateSize}px, lead ${leadSize}px, briefs ${briefs.length}`);
audit();

/* ------------------------------------------------------------------ encode */

const flat = sheet.shrink(SS);
const total = PAGE * PAGE;
let ink = 0;
let bright = 0;
const mean = [0, 0, 0];
for (let i = 0; i < flat.buf.length; i += 3) {
  const r = flat.buf[i];
  const g = flat.buf[i + 1];
  const b = flat.buf[i + 2];
  mean[0] += r;
  mean[1] += g;
  mean[2] += b;
  if (Math.abs(r - GROUND[0]) + Math.abs(g - GROUND[1]) + Math.abs(b - GROUND[2]) > 12) ink++;
  if (0.299 * r + 0.587 * g + 0.114 * b > 70) bright++;
}

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function be32(v: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(v >>> 0, 0);
  return out;
}

function chunk(type: string, body: Buffer): Buffer {
  const name = Buffer.from(type, 'latin1');
  return Buffer.concat([be32(body.length), name, body, be32(crc32(Buffer.concat([name, body])))]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(PAGE, 0);
ihdr.writeUInt32BE(PAGE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // truecolour
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const stride = PAGE * 3;
const raw = Buffer.alloc((stride + 1) * PAGE);
for (let y = 0; y < PAGE; y++) {
  raw[y * (stride + 1)] = 0; // filter: none
  Buffer.from(flat.buf.buffer, flat.buf.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
}

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 'entry.png'), png);

console.log(
  JSON.stringify({
    file: 'entry.png',
    width: PAGE,
    height: PAGE,
    bytes: png.length,
    ink: +(ink / total).toFixed(4),
    bright: +(bright / total).toFixed(4),
    mean: mean.map((v) => Math.round(v / total)),
  }),
);
for (const b of briefs) console.log(`headline: ${b.head}`);
