// A tiny pixel renderer. Every player runs the same integer-pixel code, so the
// bucket tool fills exactly the same area in every browser (canvas anti-aliasing doesn't).
export const W = 800, H = 600;
const WHITE = 0xffffffff;

const toPixel = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return ((255 << 24) | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0; // ABGR, little endian
};

export class Raster {
  constructor() {
    this.px = new Uint32Array(W * H).fill(WHITE);
    this.ops = [];
    this.open = null;
  }

  load(ops) {
    this.ops = ops;
    this.open = null;
    this.px.fill(WHITE);
    for (const op of ops) this.paint(op);
  }

  /** Apply one op as it arrives, live. */
  apply(op) {
    if (op.k === 'undo') {
      this.ops.pop();
      return this.load(this.ops);
    }
    if (op.k === 'more') {
      if (!this.open) return;
      const from = this.open.p.length - 2;
      for (const n of op.p) this.open.p.push(n);
      return this.stroke(this.open, from);
    }
    const own = op.p ? { ...op, p: [...op.p] } : op;
    this.ops.push(own);
    this.open = own.k === 'stroke' ? own : null;
    this.paint(own);
  }

  paint(op) {
    if (op.k === 'clear') this.px.fill(WHITE);
    else if (op.k === 'fill') this.fill(op.p[0], op.p[1], toPixel(op.c));
    else if (op.k === 'stroke') this.stroke(op, 0);
  }

  stroke({ p, c, w }, from) {
    const color = toPixel(c);
    if (p.length === 2) return this.segment(p[0], p[1], p[0], p[1], w / 2, color);
    for (let i = from; i + 3 < p.length; i += 2) this.segment(p[i], p[i + 1], p[i + 2], p[i + 3], w / 2, color);
  }

  /** Fill every pixel within r of the line from (x0,y0) to (x1,y1). */
  segment(x0, y0, x1, y1, r, color) {
    const left = Math.max(0, Math.floor(Math.min(x0, x1) - r)), right = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + r));
    const top = Math.max(0, Math.floor(Math.min(y0, y1) - r)), bottom = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + r));
    const dx = x1 - x0, dy = y1 - y0, len = dx * dx + dy * dy, rr = Math.max(r * r, 0.5);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        let t = len ? ((x - x0) * dx + (y - y0) * dy) / len : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = x - x0 - t * dx, ey = y - y0 - t * dy;
        if (ex * ex + ey * ey <= rr) this.px[y * W + x] = color;
      }
    }
  }

  fill(x, y, color) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const { px } = this, target = px[y * W + x];
    if (target === color) return;
    const stack = [y * W + x];
    while (stack.length) {
      const at = stack.pop();
      if (px[at] !== target) continue;
      const row = at - (at % W);
      let l = at, r = at;
      while (l > row && px[l - 1] === target) l--;
      while (r < row + W - 1 && px[r + 1] === target) r++;
      let up = false, down = false;
      for (let i = l; i <= r; i++) {
        px[i] = color;
        const u = i >= W && px[i - W] === target, d = i < W * (H - 1) && px[i + W] === target;
        if (u && !up) stack.push(i - W);
        if (d && !down) stack.push(i + W);
        up = u; down = d;
      }
    }
  }
}
