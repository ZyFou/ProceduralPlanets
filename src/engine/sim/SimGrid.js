// ============================================================================
// SimGrid — the sphere the simulation runs on: an equi-angular cube sphere,
// n x n cells per face. Unlike a latitude / longitude grid it has no poles
// (cells differ in area by ~1.3x at most), so plates, rivers and winds cross
// every region alike. The render maps are resampled to latitude / longitude
// only at the very end (see toLatLong), where a seamless bicubic lookup is
// cheap on the GPU.
//
// Face orientation matches the engine's cube sphere (sphericalPaintMapping):
// +Z, -Z, +X, -X, +Y, -Y.
// ============================================================================

const QUARTER_PI = Math.PI / 4;

// E, W, N, S, NE, NW, SE, SW in face (i, j) steps
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

function facePoint(face, a, b, out) {
  switch (face) {
    case 0: out[0] = a; out[1] = b; out[2] = 1; break;
    case 1: out[0] = -a; out[1] = b; out[2] = -1; break;
    case 2: out[0] = 1; out[1] = b; out[2] = -a; break;
    case 3: out[0] = -1; out[1] = b; out[2] = a; break;
    case 4: out[0] = a; out[1] = 1; out[2] = -b; break;
    default: out[0] = a; out[1] = -1; out[2] = b; break;
  }
  return out;
}

const FACE_AXIS = [2, 2, 0, 0, 1, 1];

export class SimGrid {
  constructor(n) {
    this.n = n;
    this.faceCells = n * n;
    this.count = 6 * n * n;
    /** Angular size of a cell at a face centre (radians). */
    this.cellAngle = (Math.PI / 2) / n;
    this.dirs = new Float32Array(this.count * 3);
    /** Relative solid angle of each cell (mean 1). */
    this.area = new Float32Array(this.count);
    /** 8 neighbours per cell (-1: none, at the 8 cube corners). */
    this.nbr = new Int32Array(this.count * 8);
    /** Angular distance to each neighbour (radians). */
    this.nbrDist = new Float32Array(this.count * 8);
    this._build();
    this._latLong = new Map();
  }

  _build() {
    const { n, dirs, area, nbr, nbrDist } = this;
    const p = [0, 0, 0];
    let total = 0;
    for (let f = 0; f < 6; f++) {
      for (let j = 0; j < n; j++) {
        const b = Math.tan(QUARTER_PI * ((j + 0.5) / n * 2 - 1));
        for (let i = 0; i < n; i++) {
          const a = Math.tan(QUARTER_PI * ((i + 0.5) / n * 2 - 1));
          const c = f * n * n + j * n + i;
          facePoint(f, a, b, p);
          const l = Math.hypot(p[0], p[1], p[2]);
          dirs[c * 3] = p[0] / l; dirs[c * 3 + 1] = p[1] / l; dirs[c * 3 + 2] = p[2] / l;
          // d(solid angle) of the equi-angular parametrisation
          const w = (1 + a * a) * (1 + b * b) / Math.pow(1 + a * a + b * b, 1.5);
          area[c] = w;
          total += w;
        }
      }
    }
    const mean = total / this.count;
    for (let c = 0; c < this.count; c++) area[c] /= mean;

    // Neighbours across the cube edges: step on the (unwarped) cube lattice,
    // fold what sticks out over the edge onto the adjacent face. The warp is
    // the same along both sides of an edge, so the lattice topology holds.
    for (let f = 0; f < 6; f++) {
      const axis = FACE_AXIS[f];
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const c = f * n * n + j * n + i;
          for (let k = 0; k < 8; k++) {
            const ii = i + STEPS[k][0], jj = j + STEPS[k][1];
            let target = -1;
            if (ii >= 0 && ii < n && jj >= 0 && jj < n) {
              target = f * n * n + jj * n + ii;
            } else if ((ii < 0 || ii >= n) && (jj < 0 || jj >= n)) {
              target = -1;   // diagonal over a cube corner: three faces meet, no such cell
            } else {
              facePoint(f, (ii + 0.5) / n * 2 - 1, (jj + 0.5) / n * 2 - 1, p);
              for (let x = 0; x < 3; x++) {
                if (x === axis || Math.abs(p[x]) <= 1) continue;
                const over = Math.abs(p[x]) - 1;
                p[x] = Math.sign(p[x]);
                p[axis] = Math.sign(p[axis]) * (1 - over);
              }
              target = this._latticeCell(p[0], p[1], p[2]);
            }
            nbr[c * 8 + k] = target;
            if (target >= 0) {
              const d = dirs[c * 3] * dirs[target * 3] + dirs[c * 3 + 1] * dirs[target * 3 + 1] + dirs[c * 3 + 2] * dirs[target * 3 + 2];
              nbrDist[c * 8 + k] = Math.acos(Math.min(1, d));
            }
          }
        }
      }
    }
  }

  // cell of a point on the unit cube, on the unwarped lattice
  _latticeCell(x, y, z) {
    const n = this.n;
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    let face, a, b;
    if (az >= ax && az >= ay) { face = z >= 0 ? 0 : 1; a = (face === 0 ? x : -x) / az; b = y / az; }
    else if (ax >= ay) { face = x >= 0 ? 2 : 3; a = (face === 2 ? -z : z) / ax; b = y / ax; }
    else { face = y >= 0 ? 4 : 5; a = x / ay; b = (face === 4 ? -z : z) / ay; }
    const i = Math.min(n - 1, Math.max(0, Math.floor((a + 1) * 0.5 * n)));
    const j = Math.min(n - 1, Math.max(0, Math.floor((b + 1) * 0.5 * n)));
    return face * n * n + j * n + i;
  }

  /** Cell containing a direction (need not be normalised). */
  cellOf(x, y, z) {
    const n = this.n;
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    let face, a, b;
    if (az >= ax && az >= ay) { face = z >= 0 ? 0 : 1; a = (face === 0 ? x : -x) / az; b = y / az; }
    else if (ax >= ay) { face = x >= 0 ? 2 : 3; a = (face === 2 ? -z : z) / ax; b = y / ax; }
    else { face = y >= 0 ? 4 : 5; a = x / ay; b = (face === 4 ? -z : z) / ay; }
    let i = ((Math.atan(a) / QUARTER_PI + 1) * 0.5 * n) | 0;
    let j = ((Math.atan(b) / QUARTER_PI + 1) * 0.5 * n) | 0;
    if (i >= n) i = n - 1;
    if (j >= n) j = n - 1;
    return face * n * n + j * n + i;
  }

  /**
   * The four cells around a direction and their bilinear weights, written to
   * `out` (8 entries: 4 indices, 4 weights). Crosses the cube edges through
   * the neighbour table.
   */
  bilinear(x, y, z, out) {
    const n = this.n, nbr = this.nbr;
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    let face, a, b;
    if (az >= ax && az >= ay) { face = z >= 0 ? 0 : 1; a = (face === 0 ? x : -x) / az; b = y / az; }
    else if (ax >= ay) { face = x >= 0 ? 2 : 3; a = (face === 2 ? -z : z) / ax; b = y / ax; }
    else { face = y >= 0 ? 4 : 5; a = x / ay; b = (face === 4 ? -z : z) / ay; }
    const fi = (Math.atan(a) / QUARTER_PI + 1) * 0.5 * n - 0.5;
    const fj = (Math.atan(b) / QUARTER_PI + 1) * 0.5 * n - 0.5;
    const i0 = Math.floor(fi), j0 = Math.floor(fj);
    const tx = fi - i0, ty = fj - j0;
    // the in-face cell closest to the sample; the others are its neighbours
    const ci = Math.min(n - 1, Math.max(0, tx < 0.5 ? i0 : i0 + 1));
    const cj = Math.min(n - 1, Math.max(0, ty < 0.5 ? j0 : j0 + 1));
    const base = face * n * n + cj * n + ci;
    const sx = i0 < ci ? -1 : 1, sy = j0 < cj ? -1 : 1;   // where the other column / row lies
    const kx = sx > 0 ? 0 : 1, ky = sy > 0 ? 2 : 3;
    const kd = sx > 0 ? (sy > 0 ? 4 : 6) : (sy > 0 ? 5 : 7);
    const wx = sx > 0 ? tx : 1 - tx, wy = sy > 0 ? ty : 1 - ty;   // weight of the far column / row
    const cx = nbr[base * 8 + kx], cy = nbr[base * 8 + ky];
    let cd = nbr[base * 8 + kd];
    if (cd < 0) cd = wx > wy ? cx : cy;
    out[0] = base; out[1] = cx; out[2] = cy; out[3] = cd;
    out[4] = (1 - wx) * (1 - wy); out[5] = wx * (1 - wy); out[6] = (1 - wx) * wy; out[7] = wx * wy;
    return out;
  }

  /** Bilinear sample of a per-cell field along a direction. */
  sample(field, x, y, z) {
    const o = this.bilinear(x, y, z, _bl);
    return field[o[0]] * o[4] + field[o[1]] * o[5] + field[o[2]] * o[6] + field[o[3]] * o[7];
  }

  /**
   * Resampling table from this grid to a width x height latitude / longitude
   * map (row 0 = south pole, column 0 = longitude -180, the texel centre
   * convention of the terrain shader): 4 cell indices + 4 weights per texel.
   */
  latLongTable(width, height) {
    const key = `${width}x${height}`;
    let table = this._latLong.get(key);
    if (table) return table;
    const index = new Int32Array(width * height * 4);
    const weight = new Float32Array(width * height * 4);
    const nearest = new Int32Array(width * height);
    const o = new Float64Array(8);
    for (let y = 0; y < height; y++) {
      const lat = ((y + 0.5) / height - 0.5) * Math.PI;
      const cl = Math.cos(lat), sl = Math.sin(lat);
      for (let x = 0; x < width; x++) {
        const lon = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
        const dx = cl * Math.cos(lon), dz = cl * Math.sin(lon);
        this.bilinear(dx, sl, dz, o);
        const t = (y * width + x) * 4;
        let best = 0;
        for (let k = 0; k < 4; k++) {
          index[t + k] = o[k]; weight[t + k] = o[4 + k];
          if (o[4 + k] > o[4 + best]) best = k;
        }
        nearest[y * width + x] = o[best];
      }
    }
    table = { width, height, index, weight, nearest };
    this._latLong.set(key, table);
    return table;
  }

  /** Bilinear resample of a per-cell field to a latitude / longitude map. */
  toLatLong(field, width, height, out = new Float32Array(width * height)) {
    const { index, weight } = this.latLongTable(width, height);
    for (let t = 0, k = 0; t < out.length; t++, k += 4) {
      out[t] = field[index[k]] * weight[k] + field[index[k + 1]] * weight[k + 1]
        + field[index[k + 2]] * weight[k + 2] + field[index[k + 3]] * weight[k + 3];
    }
    return out;
  }

  /** Nearest-cell resample (categorical fields: plates, biomes). */
  toLatLongNearest(field, width, height, out = new Uint8Array(width * height)) {
    const { nearest } = this.latLongTable(width, height);
    for (let t = 0; t < out.length; t++) out[t] = field[nearest[t]];
    return out;
  }

  /** One pass of neighbour averaging (area-agnostic box blur over the 8 neighbours). */
  blur(field, amount = 1, scratch = new Float32Array(this.count)) {
    const { nbr, count } = this;
    for (let c = 0; c < count; c++) {
      let sum = 0, w = 0;
      for (let k = 0; k < 8; k++) {
        const t = nbr[c * 8 + k];
        if (t < 0) continue;
        const wk = k < 4 ? 1 : 0.7;
        sum += field[t] * wk; w += wk;
      }
      scratch[c] = field[c] + (sum / w - field[c]) * amount;
    }
    field.set(scratch);
    return field;
  }
}

const _bl = new Float64Array(8);

const grids = new Map();
/** Shared grid of a resolution (the neighbour tables are costly to build). */
export function getSimGrid(n) {
  let grid = grids.get(n);
  if (!grid) { grid = new SimGrid(n); grids.set(n, grid); }
  return grid;
}
