/* omr.js — find staves, measures and note columns in a photo of a drum sheet.
   Runs entirely in the browser on a canvas. No server.
   OMR.analyze(source) -> { W, H, angle, staves:[{lines:[5 y], s, x0, x1, bars:[{x0, x1, notes:[x]}]}], canvas }
   All coordinates are in the returned (straightened, resized) canvas. */
(function (root) {
  'use strict';
  const WORK_W = 1600;

  function toGray(src) {
    const w0 = src.naturalWidth || src.width, h0 = src.naturalHeight || src.height;
    const k = WORK_W / w0, W = WORK_W, H = Math.round(h0 * k);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.drawImage(src, 0, 0, W, H);
    return { c, W, H, k };
  }
  function grayOf(c) {
    const W = c.width, H = c.height;
    const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
    const gr = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < gr.length; i++, j += 4) gr[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    return gr;
  }
  // smear along rows: horizontal staff lines survive, speckle noise fades
  function hblur(gr, W, H, r) {
    const o = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W; let a = 0, n = 0;
      for (let x = 0; x < Math.min(W, r); x++) { a += gr[row + x]; n++; }
      for (let x = 0; x < W; x++) {
        if (x + r < W) { a += gr[row + x + r]; n++; }
        if (x - r - 1 >= 0) { a -= gr[row + x - r - 1]; n--; }
        o[row + x] = a / n;
      }
    }
    return o;
  }
  // thin horizontal lines: pixels darker than the pixels a little above and below (after smearing along rows)
  function lineMask(gr, W, H) {
    const hb = hblur(gr, W, H, 10), m = new Uint8Array(W * H);
    for (let y = 4; y < H - 4; y++) for (let x = 0; x < W; x++) {
      const v = hb[y * W + x] + 5;
      for (let d = 2; d <= 4; d++) if (v < hb[(y - d) * W + x] && v < hb[(y + d) * W + x]) { m[y * W + x] = 1; break; }
    }
    return m;
  }
  // dark = noticeably darker than the local average (handles shadows / uneven light)
  function binarize(gr, W, H, ratio = 0.82, cap = 215) {
    const r = Math.max(8, Math.round(W / 50));
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) { row += gr[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; }
    }
    const b = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
        const sum = S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0];
        const mean = sum / ((x1 - x0) * (y1 - y0));
        b[y * W + x] = gr[y * W + x] < mean * ratio && gr[y * W + x] < cap ? 1 : 0;
      }
    }
    return b;
  }
  // tilt: staff lines give the sharpest row histogram when the page is level
  function findAngle(b, W, H) {
    const pts = [];
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (b[y * W + x]) pts.push(x - W / 2, y);
    let best = 0, bestV = -1;
    const score = (deg) => {
      const t = Math.tan(deg * Math.PI / 180), hist = new Float64Array(H + 2);
      for (let i = 0; i < pts.length; i += 2) { const yy = Math.round(pts[i + 1] - pts[i] * t); if (yy >= 0 && yy < H) hist[yy]++; }
      let v = 0; for (let i = 0; i < H; i++) v += hist[i] * hist[i];
      return v;
    };
    for (let a = -4; a <= 4.001; a += 0.25) { const v = score(a); if (v > bestV) { bestV = v; best = a; } }
    const coarse = best;
    for (let a = coarse - 0.25; a <= coarse + 0.25; a += 0.05) { const v = score(a); if (v > bestV) { bestV = v; best = a; } }
    return best;
  }
  function rotate(c, deg) {
    const W = c.width, H = c.height, o = document.createElement('canvas'); o.width = W; o.height = H;
    const g = o.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.translate(W / 2, H / 2); g.rotate(-deg * Math.PI / 180); g.translate(-W / 2, -H / 2);
    g.drawImage(c, 0, 0);
    return o;
  }

  // 5 evenly spaced lines among candidate rows -> staff candidates, strongest first, not overlapping
  function pickStaves(ys, str, minScore) {
    const cands = [];
    for (let i = 0; i + 4 < ys.length; i++) for (let e = i + 4; e < ys.length && ys[e] - ys[i] <= 140; e++) {
      const sp = (ys[e] - ys[i]) / 4; if (sp < 4) continue;
      const pick = [i];
      for (let k = 1; k < 4; k++) {
        const want = ys[i] + sp * k; let best = -1;
        for (let m = pick[k - 1] + 1; m < e; m++)
          if (Math.abs(ys[m] - want) <= Math.max(2, sp * 0.22) && (best < 0 || str[m] > str[best])) best = m;
        if (best < 0) break; pick.push(best);
      }
      if (pick.length < 4) continue;
      pick.push(e);
      cands.push({ lines: pick.map(m => ys[m]), s: sp, score: Math.min(...pick.map(m => str[m])) });
    }
    cands.sort((p, q) => q.score - p.score);
    const out = [];
    for (const c of cands) {
      if (c.score < minScore) break;
      if (out.some(t => c.lines[4] > t.lines[0] - t.s && c.lines[0] < t.lines[4] + t.s)) continue;
      out.push(c);
    }
    return out.sort((p, q) => p.lines[0] - q.lines[0]);
  }

  // Photos of real pages are bent: staff lines are curves, not straight rows. Cut the page into narrow
  // vertical strips, find staves in each strip (almost straight there), then chain them across strips.
  // Each staff gets st.Y[i][x]: the height of line i at every column x.
  function findStaves(m, W, H) {
    const NS = 12, sw = W / NS, strips = [];
    for (let k = 0; k < NS; k++) {
      const xa = Math.round(k * sw), xb = Math.round((k + 1) * sw), w = xb - xa;
      const run = new Float32Array(H);
      for (let y = 1; y < H - 1; y++) {
        let n = 0; const r0 = (y - 1) * W, r1 = y * W, r2 = (y + 1) * W;
        for (let x = xa; x < xb; x++) if (m[r1 + x] || m[r0 + x] || m[r2 + x]) n++;
        run[y] = n;
      }
      const lines = [];
      for (let y = 0; y < H; y++) if (run[y] > w * 0.35) {
        const L = lines[lines.length - 1];
        if (L && y - L.y1 <= 1) L.y1 = y; else lines.push({ y0: y, y1: y });
      }
      const ys = lines.map(L => (L.y0 + L.y1) / 2);
      const str = lines.map(L => { let v = 0; for (let y = L.y0; y <= L.y1; y++) v = Math.max(v, run[y]); return v; });
      strips.push({ cx: (xa + xb) / 2, staves: pickStaves(ys, str, w * 0.35) });
    }
    // chain staves of neighbouring strips (a strip may be skipped, e.g. where a big clef sits)
    const chains = [];
    for (let k = 0; k < NS; k++) for (const c of strips[k].staves) {
      let best = null, bd = Infinity;
      for (const ch of chains) {
        const last = ch[ch.length - 1];
        if (k - last.k > 3 || last.k === k) continue;
        const d = Math.abs(last.lines[0] - c.lines[0]) + Math.abs(last.lines[4] - c.lines[4]);
        if (d < Math.max(c.s, last.s) * 1.6 * (k - last.k) && Math.abs(last.s - c.s) < c.s * 0.25 && d < bd) { bd = d; best = ch; }
      }
      const node = { k, x: strips[k].cx, lines: c.lines, s: c.s };
      if (best) best.push(node); else chains.push([node]);
    }
    const staves = [];
    for (const ch of chains) {
      if (ch.length < 3) continue;
      const ss = ch.map(n => n.s).sort((p, q) => p - q), s = ss[ss.length >> 1];
      const Y = [0, 1, 2, 3, 4].map(i => {
        const arr = new Float32Array(W);
        for (let x = 0; x < W; x++) {
          let j = 0; while (j + 1 < ch.length && ch[j + 1].x < x) j++;
          const A = ch[Math.min(j, ch.length - 2)], B = ch[Math.min(j + 1, ch.length - 1)];
          const t = B.x === A.x ? 0 : (x - A.x) / (B.x - A.x);
          // beyond the first/last strip keep the edge height (extrapolating a slope runs away quickly)
          arr[x] = A.lines[i] + (B.lines[i] - A.lines[i]) * Math.max(-1.5, Math.min(2.5, t));   // short linear extension past the end strips; the snap step fixes the rest
        }
        return arr;
      });
      const mid = Y.map(a => a[W >> 1]);
      staves.push({ Y, s, lines: mid });
    }
    // drop staves that overlap a stronger (longer) one
    staves.sort((p, q) => p.lines[0] - q.lines[0]);
    const keep = [];
    for (const st of staves) {
      const prev = keep[keep.length - 1];
      if (prev && st.lines[0] < prev.lines[4] + prev.s) continue;
      keep.push(st);
    }
    // snap each staff onto the lines it actually sits on, column by column (the page curls most at its edges)
    for (const st of keep) {
      const step = 8, half = 14, R = Math.round(0.8 * st.s), offs = [];
      for (let x = 0; x < W; x += step) {
        let bestD = 0, bestV = -1;
        for (let d = -R; d <= R; d++) {
          let v = 0;
          for (let xx = Math.max(0, x - half); xx < Math.min(W, x + half); xx += 2)
            for (let i = 0; i < 5; i++) { const y = Math.round(st.Y[i][xx] + d); if (y > 0 && y < H && m[y * W + xx]) v++; }
          if (v > bestV) { bestV = v; bestD = d; }
        }
        offs.push(bestV >= 5 * (2 * half / 2) * 0.3 ? bestD : NaN);
      }
      // fill gaps with the nearest known offset, then smooth
      let last = NaN; for (let i = 0; i < offs.length; i++) if (!isNaN(offs[i])) last = offs[i]; else offs[i] = last;
      last = NaN; for (let i = offs.length - 1; i >= 0; i--) if (!isNaN(offs[i])) last = offs[i]; else offs[i] = last;
      const sm = offs.map((_, i) => { const w = offs.slice(Math.max(0, i - 2), i + 3).filter(v => !isNaN(v)).sort((p, q) => p - q); return w.length ? w[w.length >> 1] : 0; });
      for (let x = 0; x < W; x++) {
        const f = x / step, i0 = Math.min(sm.length - 1, Math.floor(f)), i1 = Math.min(sm.length - 1, i0 + 1), t = f - Math.floor(f);
        const d = sm[i0] * (1 - t) + sm[i1] * t;
        for (let i = 0; i < 5; i++) st.Y[i][x] += d;
      }
      st.lines = st.Y.map(a => a[W >> 1]);
    }
    for (const st of keep) {
      // horizontal extent: columns where most of the 5 lines are present
      const on = (x) => {
        let n = 0;
        for (let i = 0; i < 5; i++) { const r = Math.round(st.Y[i][x]); for (let d = -2; d <= 2; d++) if (m[(r + d) * W + x]) { n++; break; } }
        return n >= 3;
      };
      const onA = new Uint8Array(W); for (let x = 1; x < W - 1; x++) onA[x] = on(x) ? 1 : 0;
      const win = 40, need = 24;
      let x0 = 0, x1 = W - 1, acc = 0;
      for (let x = 0; x < win; x++) acc += onA[x];
      while (x0 + win < W && !(acc >= need && onA[x0])) { acc += onA[x0 + win] - onA[x0]; x0++; }
      acc = 0; for (let x = W - win; x < W; x++) acc += onA[x];
      while (x1 - win > 0 && !(acc >= need && onA[x1])) { acc += onA[x1 - win] - onA[x1]; x1--; }
      st.x0 = x0; st.x1 = x1;
    }
    return keep;
  }
  const yT = (st, x) => st.Y[0][Math.max(0, Math.min(st.Y[0].length - 1, Math.round(x)))];
  const yB = (st, x) => st.Y[4][Math.max(0, Math.min(st.Y[4].length - 1, Math.round(x)))];
  const onLine = (st, x, y, tol = 1.2) => { for (let i = 0; i < 5; i++) if (Math.abs(st.Y[i][x] - y) <= tol) return true; return false; };

  function colDark(b, W, x, ya, yb) {
    let n = 0, t = 0;
    for (let y = Math.max(0, Math.round(ya)); y <= Math.round(yb); y++) { t++; if (b[y * W + x] || b[y * W + x - 1] || b[y * W + x + 1]) n++; }
    return t ? n / t : 0;
  }
  function findBarlines(b, W, H, st) {
    const s = st.s;
    const xs = [];
    for (let x = Math.max(1, st.x0 - 3); x <= Math.min(W - 2, st.x1 + 3); x++) {
      const top = yT(st, x), bot = yB(st, x);
      if (colDark(b, W, x, top, bot) < 0.9) continue;
      const above = colDark(b, W, x, top - 2.2 * s, top - 0.15 * s), below = colDark(b, W, x, bot + 0.15 * s, bot + 2.2 * s);
      if (above >= 0.25 || below >= 0.25) continue;
      // a real barline is one straight stroke: the exact column (or its neighbour, the page may lean) is dark top to bottom
      let exact = 0, n = 0;
      for (let y = Math.round(top); y <= Math.round(bot); y++) { n++; if (b[y * W + x]) exact++; }
      if (exact / n >= 0.8) xs.push(x);
    }
    const groups = [];
    for (const x of xs) { const G = groups[groups.length - 1]; if (G && x - G[1] <= Math.max(3, s * 0.9)) G[1] = x; else groups.push([x, x]); }
    let bars = groups.map(([a, c]) => (a + c) / 2);
    if (!bars.length || bars[0] - st.x0 > s * 1.5) bars.unshift(st.x0);
    if (st.x1 - bars[bars.length - 1] > s * 1.5) bars.push(st.x1);
    bars = bars.filter((x, i) => i === 0 || x - bars[i - 1] > s * 2.5 || i === bars.length - 1);
    return bars;
  }

  // note columns: every drum note hangs on a stem. Find thin vertical strokes near the staff,
  // then step from the stem to where its note head sits.
  function noteColumns(b, W, H, st, xa, xb, skipLeft) {
    const s = st.s;
    const lo = Math.max(xa + Math.round(s * 0.4), Math.round(skipLeft || 0)), hi = xb - Math.round(s * 0.4);
    const stems = [];
    for (let x = lo; x <= hi; x++) {
      const top = yT(st, x), bot = yB(st, x), mid = (top + bot) / 2;
      const ya = Math.max(0, Math.round(top - 5 * s)), yb = Math.min(H - 1, Math.round(bot + 5 * s));
      let y = ya;
      while (y <= yb) {
        if (!b[y * W + x]) { y++; continue; }
        let e = y, gap = 0; const maxGap = Math.max(2, Math.round(s * 0.35));
        for (let k = y + 1; k <= yb; k++) { if (b[k * W + x]) { e = k; gap = 0; } else if (++gap > maxGap) break; }
        const len = e - y + 1;
        if (len >= 2.4 * s && len <= 9.5 * s) {
          const w = Math.max(3, Math.round(s * 0.45));
          // thin: a stem may touch a note head on one side, but is rarely dark on both sides at once
          let both = 0, one = 0, n = 0;
          for (let yy = y; yy <= e; yy++) {
            n++; const L = b[yy * W + x - w], R = b[yy * W + x + w];
            if (L && R) both++; else if (L || R) one++;
          }
          const inside = y > top - 0.3 * s && e < bot + 0.3 * s;
          // the side of a box (rehearsal letters like [A]) has a long flat line at both ends; a stem has a beam
          // or nothing at one end and a small note head at the other
          const flat = (yy) => {
            // how far a mostly-dark flat line runs to the left or right of the stroke end (photos leave small gaps)
            let best = 0; const span = Math.round(2.2 * s);
            for (let dy = -3; dy <= 3; dy++) for (const dir of [-1, 1]) {
              const r = (yy + dy) * W; let n = 0;
              for (let k = 1; k <= span; k++) if (b[r + x + dir * k] || b[r - W + x + dir * k] || b[r + W + x + dir * k]) n++;
              best = Math.max(best, n / span);
            }
            return best;
          };
          const outside = e < top - 0.2 * s || y > bot + 0.2 * s;   // staff lines are long and flat too, so only judge strokes off the staff
          if (outside && flat(y) >= 0.8 && flat(e) >= 0.8) { y = e + 1; continue; }
          // a stroke that ends well away from the staff is a stem only if it is a full stem long (tempo marks like a small quarter note are shorter)
          const nearStaff = e >= top - 1.1 * s && y <= bot + 1.1 * s;   // its note head sits on or just next to the staff
          if (!nearStaff && len < 3 * s) { y = e + 1; continue; }
          if (n && both / n < 0.25 && (both + one) / n < 0.7 && !inside) stems.push({ x, up: (y + e) / 2 < mid, len });
        }
        y = e + 1;
      }
    }
    const heads = [];
    for (let i = 0; i < stems.length;) {
      let j = i; while (j + 1 < stems.length && stems[j + 1].x - stems[j].x <= 2) j++;
      const g = stems.slice(i, j + 1), x = (g[0].x + g[g.length - 1].x) / 2, up = g.filter(t => t.up).length * 2 >= g.length;
      heads.push(x + (up ? -0.6 : 0.6) * s);
      i = j + 1;
    }
    heads.sort((p, q) => p - q);
    const out = [];
    for (const x of heads) { const L = out[out.length - 1]; if (L !== undefined && x - L < 1.4 * s) out[out.length - 1] = (L + x) / 2; else out.push(x); }
    return out;
  }

  // first measure of each line starts with a clef (and maybe a time signature): skip to the first gap after them
  function headerEnd(b, W, st, xa, xb) {
    const s = st.s;
    const ink = (x) => {
      let n = 0; const top = yT(st, x), bot = yB(st, x);
      for (let y = Math.round(top + 1); y < bot; y++) { if (onLine(st, x, y, 2.2)) continue; if (b[y * W + x]) n++; }
      return n;
    };
    let x = xa + 1, seen = false, empty = 0;
    for (; x < Math.min(xb, xa + 9 * s); x++) {
      if (ink(x) > 1) { seen = true; empty = 0; }
      else if (seen && ++empty > s * 0.8) {
        let next = x; while (next < xa + 9 * s && ink(next) <= 1) next++;
        if (next - x < s * 2.6 && next < xa + 9 * s) { let e = next; while (e < xa + 9 * s && ink(e) > 1) e++; if (e - next < s * 3) { x = e; empty = 0; continue; } }
        break;
      }
    }
    return x;
  }

  // the picture area a measure needs (staff plus stems, beams and cymbals above / below)
  function barBox(st, x0, x1, H) {
    let top = Infinity, bot = -Infinity;
    for (let x = Math.round(x0); x <= Math.round(x1); x += 4) { top = Math.min(top, yT(st, x)); bot = Math.max(bot, yB(st, x)); }
    return { top: Math.max(0, top - 4.3 * st.s), bot: Math.min(H, bot + 3.9 * st.s) };
  }

  function analyze(src) {
    const t0 = performance.now();
    const base = toGray(src);
    // light threshold catches thin grey staff lines; dark threshold is for the symbols
    const angle = findAngle(lineMask(grayOf(base.c), base.W, base.H), base.W, base.H);
    const c = Math.abs(angle) > 0.04 ? rotate(base.c, angle) : base.c;
    const gr = grayOf(c), W = base.W, H = base.H;
    const b = binarize(gr, W, H), bl = lineMask(gr, W, H);
    const staves = findStaves(bl, W, H);
    for (const st of staves) {
      let xs = findBarlines(b, W, H, st);
      // clef and time signature can look like a barline: ignore anything inside the line's header
      if (xs.length > 2) { const h = headerEnd(b, W, st, xs[0], xs[xs.length - 1]); xs = xs.filter((x, i) => i === 0 || x > h); }
      st.bars = [];
      for (let i = 0; i + 1 < xs.length; i++) {
        // stems never lie fully inside the staff, so clef and time signature are skipped on their own
        const notes = noteColumns(b, W, H, st, Math.round(xs[i]), Math.round(xs[i + 1]), 0);
        let head = i === 0 ? headerEnd(b, W, st, xs[0], xs[1]) : null;
        if (head && notes.length && notes[0] < head + st.s) head = Math.min(head, notes[0] - st.s);
        st.bars.push({ x0: xs[i], x1: xs[i + 1], notes, head, ...barBox(st, xs[i], xs[i + 1], H) });
      }
    }
    return { W, H, k: base.k, angle, staves, canvas: c, ms: Math.round(performance.now() - t0) };
  }

  // fallback timing (no AI): try every way to place the n notes on the 16 steps of the bar and keep the one
  // whose spacing fits the picture best. Positions must be a straight line of step number (equal steps),
  // step 0 must sit near the start of the bar and step 16 near the barline. Beats and eighths are preferred.
  let GAMMAS = [0.6, 0.8, 1];
  function gridOnsets(bar, steps = 16) {
    const xs = bar.notes, n = xs.length;
    if (!n) return [];
    if (n > steps) return xs.map((_, i) => Math.min(steps - 1, i));
    const start = bar.head || bar.x0, span = bar.x1 - start;
    let best = null, bestC = Infinity;
    const pick = new Array(n);
    const prior = (o) => o % 4 === 0 ? 0 : o % 2 === 0 ? 0.04 : 0.1;
    // printed music gives short notes relatively more room than long ones: room ~ duration^gamma
    const W8 = new Array(n + 1);
    const evalPick = (gamma) => {
      W8[0] = 0;
      for (let i = 1; i <= n; i++) { const d = (i < n ? pick[i] : steps) - pick[i - 1]; W8[i] = W8[i - 1] + Math.pow(d, gamma); }
      const unit = W8[n] / steps;            // average room per step
      const w = (i) => (i === 0 ? 0 : W8[i]) / unit + pick[0];
      let so = 0, sx = 0, soo = 0, sox = 0;
      for (let i = 0; i < n; i++) { const o = w(i); so += o; sx += xs[i]; soo += o * o; sox += o * xs[i]; }
      let bta, a;
      if (n === 1) { bta = span / steps; a = xs[0] - pick[0] * bta; }
      else { const den = n * soo - so * so; if (Math.abs(den) < 1e-9) return; bta = (n * sox - so * sx) / den; a = (sx - bta * so) / n; }
      if (!(bta > span / steps * 0.45) || bta > span / steps * 1.6) return;
      let c = 0;
      for (let i = 0; i < n; i++) { const r = (xs[i] - a - bta * w(i)) / bta; c += r * r; c += prior(pick[i]); }
      const endGap = (bar.x1 - (a + (W8[n] / unit + pick[0]) * bta)) / bta;
      if (endGap < -3) c += (endGap + 3) ** 2; if (endGap > 3) c += (endGap - 3) ** 2;
      const startGap = (a - start) / bta;
      if (startGap < -1) c += (startGap + 1) ** 2; if (startGap > 4) c += (startGap - 4) ** 2;
      if (pick[0] !== 0) c += 0.3;
      if (c < bestC) { bestC = c; best = pick.slice(); }
    };
    const rec = (i, from) => {
      if (i === n) { for (const g of GAMMAS) evalPick(g); return; }
      for (let o = from; o <= steps - (n - i); o++) { pick[i] = o; rec(i + 1, o + 1); }
    };
    rec(0, 0);
    return best || xs.map((x) => Math.max(0, Math.min(steps - 1, Math.round(((x - start) / span) * steps))));
  }

  root.OMR = { analyze, gridOnsets, barBox, setGammas: (g) => { GAMMAS = g; }, _: { headerEnd, findBarlines, toGray, grayOf, binarize, hblur, lineMask, findAngle, rotate, findStaves } };
})(typeof window !== 'undefined' ? window : globalThis);
