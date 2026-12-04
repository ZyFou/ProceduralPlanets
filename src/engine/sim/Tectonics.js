// ============================================================================
// Tectonics — rigid plates drifting over the sphere.
//
// Every plate carries its crust in its own frame (a raster on the same cube
// grid as the world, plus a rotation): the crust never gets resampled as the
// plate moves, so continents keep their shape for as long as they survive.
// Each step the plates rotate about their Euler poles and the world grid is
// re-read through them:
//   - a world cell under two plates is a convergent boundary: the denser
//     crust (ocean under continent, old ocean under young) subducts and is
//     removed, and the upper plate is lifted (cordilleras, island arcs).
//     Continent on continent: the lower one's crust piles onto the upper
//     one (collision ranges), the plates brake and eventually weld together;
//   - a world cell under no plate is a divergent boundary: new oceanic crust
//     is accreted to the nearest plates (mid-ocean ridges). The ocean floor
//     then sinks with its age.
// Large continents rift apart again, so the map goes through cycles of
// assembly and break-up.
//
// Units: kilometres, million years (Myr), radians.
// ============================================================================

const RIDGE_DEPTH = -2.5;      // km: fresh crust at a spreading ridge
const ABYSS_DEPTH = -6.0;
/** Thermal subsidence: the ocean floor deepens with the square root of its age. */
export const oceanDepth = (age) => Math.max(ABYSS_DEPTH, RIDGE_DEPTH - 0.35 * Math.sqrt(age));

const REF_SPEED = 0.0085;      // rad / Myr (~5.4 cm / year on an Earth-sized planet)
const CORDILLERA_MAX = 5.4;    // km: ocean under continent
const COLLISION_MAX = 8.6;     // km: continent on continent
const ARC_MAX = 1.4;           // km: volcanic island arcs

const cross = (a, b, out) => {
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
  out[0] = x; out[1] = y; out[2] = z;
  return out;
};
const normalize = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  v[0] /= l; v[1] /= l; v[2] /= l;
  return v;
};

export class Tectonics {
  /**
   * @param {SimGrid} grid
   * @param {object} options { rng, noise, plates, land, plateSpeed, erosion }
   */
  constructor(grid, { rng, noise, plates = 12, land = 0.3, plateSpeed = 1, erosion = 1 }) {
    this.grid = grid;
    this.rng = rng;
    this.noise = noise;
    this.speed = REF_SPEED * plateSpeed;
    this.erosion = erosion;
    this.targetPlates = plates;
    this.land = land;
    this.seaLevel = 0;   // km, relative to the crust's own datum
    this.maxPlates = Math.max(plates + 8, 16);
    this.minPlates = Math.max(3, Math.round(plates * 0.5));
    /** Largest step that moves the fastest plate about one cell and a half. */
    this.dt = (1.5 * grid.cellAngle) / (this.speed * 1.5);
    this.time = 0;
    this.stepIndex = 0;
    this.events = [];
    this.nextId = 1;

    const M = grid.count;
    // world composite, rebuilt every step
    this.elev = new Float32Array(M);
    this.age = new Float32Array(M);
    this.cont = new Uint8Array(M);
    this.orog = new Float32Array(M);
    this.plateId = new Uint8Array(M);
    this.boundary = new Uint8Array(M);   // 1 convergent, 2 divergent (this step)
    this.owner = new Int16Array(M);
    this.local = new Int32Array(M);
    this._gaps = new Int32Array(M);
    this._assign = new Int16Array(M);
    this._seam = new Uint8Array(M);
    this.trench = new Float32Array(M);     // 0..1 depth of the subduction trench
    this._trenchNow = new Uint8Array(M);
    this._pairs = new Map();
    this._polarity = new Map();
    this.plates = [];
    this.hotspots = Array.from({ length: 5 + rng.int(4) }, () => rng.unit());
    this._init(plates, land);
  }

  // ------------------------------------------------------------------ set-up
  _newPlate() {
    const M = this.grid.count;
    return {
      id: this.nextId++,
      R: new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),   // local -> world, row-major
      w: new Float64Array(3),                              // angular velocity, world frame
      target: new Float64Array(3),
      retarget: 0,
      mask: new Uint8Array(M), h: new Float32Array(M), age: new Float32Array(M),
      cont: new Uint8Array(M), orog: new Float32Array(M),
      count: 0, contCount: 0,
      cap: new Float64Array([0, 1, 0, -1]),   // bounding cap (local frame): centre, cos(radius)
      sum: new Float64Array(3), contSum: new Float64Array(3),
      lastRift: -1e9,
    };
  }

  _init(plateCount, land) {
    const { grid, rng, noise } = this;
    const M = grid.count, dirs = grid.dirs;

    // plate seeds, kept apart
    const seeds = [];
    for (let tries = 0; seeds.length < plateCount && tries < 4000; tries++) {
      const s = rng.unit();
      const minDot = Math.cos(Math.min(1.1, 2.6 / Math.sqrt(plateCount)));
      if (seeds.every((o) => o[0] * s[0] + o[1] * s[1] + o[2] * s[2] < minDot) || tries > 3000) seeds.push(s);
    }
    const sizes = seeds.map(() => rng.range(0.72, 1.3));
    for (let p = 0; p < seeds.length; p++) this.plates.push(this._newPlate());

    // continents: a low-frequency fractal cut at the land quantile
    const o1 = rng.range(0, 90), o2 = rng.range(0, 90), o3 = rng.range(0, 90), o4 = rng.range(0, 90);
    const field = new Float32Array(M);
    for (let c = 0; c < M; c++) {
      const x = dirs[c * 3], y = dirs[c * 3 + 1], z = dirs[c * 3 + 2];
      field[c] = noise.fbm(x * 1.15 + o1, y * 1.15, z * 1.15, 5) + 0.45 * noise.fbm(x * 0.55, y * 0.55 + o2, z * 0.55, 2);
    }
    const sorted = Float32Array.from(field).sort();
    const landCut = sorted[Math.min(M - 1, Math.floor(M * (1 - land)))];
    const shelfCut = sorted[Math.min(M - 1, Math.floor(M * (1 - Math.min(0.95, land * 1.22 + 0.02))))];
    const top = sorted[M - 1];

    for (let c = 0; c < M; c++) {
      const x = dirs[c * 3], y = dirs[c * 3 + 1], z = dirs[c * 3 + 2];
      // noise-warped Voronoi: plate outlines wander instead of running straight
      const wx = x + 0.3 * noise.fbm(x * 1.7 + 11.3, y * 1.7, z * 1.7, 3);
      const wy = y + 0.3 * noise.fbm(x * 1.7, y * 1.7 + 47.9, z * 1.7, 3);
      const wz = z + 0.3 * noise.fbm(x * 1.7, y * 1.7, z * 1.7 + 83.1, 3);
      const wl = Math.hypot(wx, wy, wz);
      let best = 0, bestD = Infinity;
      for (let p = 0; p < seeds.length; p++) {
        const s = seeds[p];
        const d = Math.acos(Math.max(-1, Math.min(1, (wx * s[0] + wy * s[1] + wz * s[2]) / wl))) / sizes[p];
        if (d < bestD) { bestD = d; best = p; }
      }
      const plate = this.plates[best];
      plate.mask[c] = 1;
      plate.count++;
      const f = field[c];
      if (f > shelfCut) {
        plate.cont[c] = 1;
        plate.contCount++;
        const t = Math.max(0, (f - landCut) / Math.max(top - landCut, 1e-6));
        let h = f > landCut ? 0.08 + 1.25 * Math.pow(t, 0.85) : -0.32 * (landCut - f) / Math.max(landCut - shelfCut, 1e-6);
        h += 0.16 * noise.fbm(x * 5.5 + o3, y * 5.5, z * 5.5, 3) * (f > landCut ? 1 : 0.3);
        // worn-down ranges from before the simulation starts
        const old = noise.ridged(x * 2.1, y * 2.1 + o4, z * 2.1, 3) - 0.62;
        if (old > 0 && f > landCut) { h += old * 5.2; plate.orog[c] = Math.min(0.5, old * 2.5); }
        plate.h[c] = Math.max(-0.4, h);
        plate.age[c] = 800;
      } else {
        plate.age[c] = 35 + 110 * (0.5 + 0.5 * noise.fbm(x * 1.4, y * 1.4, z * 1.4 + o3, 3));
      }
    }
    this.plates = this.plates.filter((p) => p.count > 0);
    for (const plate of this.plates) {
      this._refreshCap(plate, true);
      this._retarget(plate, true);
      plate.w.set(plate.target);
    }
    this._compose(true);
  }

  _retarget(plate, fresh = false) {
    const { rng } = this;
    // A pole far from the plate: the plate travels. (A pole inside it would
    // spin it in place and grind its edges into a perfect circle.)
    const R = plate.R, cap = plate.cap;
    const centre = [R[0] * cap[0] + R[1] * cap[1] + R[2] * cap[2], R[3] * cap[0] + R[4] * cap[1] + R[5] * cap[2], R[6] * cap[0] + R[7] * cap[1] + R[8] * cap[2]];
    const axis = cross(centre, rng.unit(), [0, 0, 0]);
    const tilt = rng.unit();
    for (let i = 0; i < 3; i++) axis[i] += tilt[i] * 0.45;
    normalize(axis);
    if (!fresh) {
      // a new pole near the current one: plates change course, rarely reverse
      const l = Math.hypot(plate.w[0], plate.w[1], plate.w[2]) || 1;
      for (let i = 0; i < 3; i++) axis[i] = axis[i] * 0.75 + (plate.w[i] / l) * 0.65;
      normalize(axis);
    }
    // continents ride slower than ocean floor
    const contFrac = plate.count ? plate.contCount / plate.count : 0;
    const speed = this.speed * rng.range(0.4, 1.1) * (1 - 0.45 * contFrac);
    for (let i = 0; i < 3; i++) plate.target[i] = axis[i] * speed;
    plate.retarget = this.time + rng.range(45, 110);
  }

  // bounding cap of a plate's crust in its own frame: most plates are tested
  // against a world cell with one dot product
  _refreshCap(plate, recentre) {
    const { dirs, count: M } = this.grid;
    const { mask, cap } = plate;
    if (recentre) {
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < M; k++) if (mask[k]) { sx += dirs[k * 3]; sy += dirs[k * 3 + 1]; sz += dirs[k * 3 + 2]; }
      const l = Math.hypot(sx, sy, sz);
      if (l > 1e-6) { cap[0] = sx / l; cap[1] = sy / l; cap[2] = sz / l; }
    }
    let minDot = 1;
    for (let k = 0; k < M; k++) {
      if (!mask[k]) continue;
      const d = dirs[k * 3] * cap[0] + dirs[k * 3 + 1] * cap[1] + dirs[k * 3 + 2] * cap[2];
      if (d < minDot) minDot = d;
    }
    this._setCap(plate, minDot);
  }

  _setCap(plate, minDot) {
    const angle = Math.acos(Math.max(-1, Math.min(1, minDot))) + this.grid.cellAngle * 2.5;
    plate.cap[3] = angle >= Math.PI ? -2 : Math.cos(angle);
  }

  // ------------------------------------------------------------------- step
  step() {
    const dt = this.dt;
    this.time += dt;
    this.stepIndex++;
    this._move(dt);
    this._claim();
    this._fillGaps();
    this._reconcile();
    this._hotspots(dt);
    this._evolveCrust(dt);
    this._compose(false);
    this._reorganise(dt);
  }

  _move(dt) {
    const m = _m;
    for (const plate of this.plates) {
      const { w, R, target } = plate;
      if (this.time > plate.retarget) this._retarget(plate);
      const ease = Math.min(1, dt / 28);
      for (let i = 0; i < 3; i++) w[i] += (target[i] - w[i]) * ease;
      const speed = Math.hypot(w[0], w[1], w[2]);
      if (speed < 1e-9) continue;
      // Rodrigues rotation of angle speed * dt about w, applied on the left
      const a = speed * dt, c = Math.cos(a), s = Math.sin(a), t = 1 - c;
      const x = w[0] / speed, y = w[1] / speed, z = w[2] / speed;
      m[0] = t * x * x + c; m[1] = t * x * y - s * z; m[2] = t * x * z + s * y;
      m[3] = t * x * y + s * z; m[4] = t * y * y + c; m[5] = t * y * z - s * x;
      m[6] = t * x * z - s * y; m[7] = t * y * z + s * x; m[8] = t * z * z + c;
      for (let col = 0; col < 3; col++) {
        const r0 = R[col], r1 = R[3 + col], r2 = R[6 + col];
        R[col] = m[0] * r0 + m[1] * r1 + m[2] * r2;
        R[3 + col] = m[3] * r0 + m[4] * r1 + m[5] * r2;
        R[6 + col] = m[6] * r0 + m[7] * r1 + m[8] * r2;
      }
      if (this.stepIndex % 32 === 0) orthonormalize(R);
    }
  }

  // true when plate p's crust (at its cell k) rides over plate q's (at K)
  _above(p, k, q, K) {
    const pc = p.cont[k], qc = q.cont[K];
    // continents are too light to sink under ocean floor
    if (pc !== qc) return pc === 1;
    // like against like: one plate of the pair stays on top along the whole
    // boundary (decided per cell, the two would shred each other)
    const key = p.id < q.id ? p.id * 65536 + q.id : q.id * 65536 + p.id;
    let polarity = this._polarity.get(key);
    if (!polarity || this.time - polarity.t > 40) {
      // young (warm, light) ocean floor over old; the higher continent on top
      const pUp = pc ? p.h[k] >= q.h[K] : p.age[k] <= q.age[K];
      polarity = { upper: pUp ? p.id : q.id, t: this.time };
      this._polarity.set(key, polarity);
    }
    polarity.t = this.time;
    return polarity.upper === p.id;
  }

  // which plate covers each world cell (the top one where several do)
  _claim() {
    const { grid, plates, owner, local, boundary } = this;
    const dirs = grid.dirs, M = grid.count;
    const np = plates.length;
    boundary.fill(0);
    for (let c = 0; c < M; c++) {
      const x = dirs[c * 3], y = dirs[c * 3 + 1], z = dirs[c * 3 + 2];
      let top = -1, topK = 0;
      for (let p = 0; p < np; p++) {
        const plate = plates[p], R = plate.R, cap = plate.cap;
        const lx = R[0] * x + R[3] * y + R[6] * z;
        const ly = R[1] * x + R[4] * y + R[7] * z;
        const lz = R[2] * x + R[5] * y + R[8] * z;
        if (lx * cap[0] + ly * cap[1] + lz * cap[2] < cap[3]) continue;
        const k = grid.cellOf(lx, ly, lz);
        if (!plate.mask[k]) continue;
        if (top < 0) { top = p; topK = k; }
        else {
          boundary[c] = 1;
          if (this._above(plate, k, plates[top], topK)) { top = p; topK = k; }
        }
      }
      owner[c] = top;
      local[c] = topK;
    }
  }

  // Every plate's crust against the world's owners, in the plate's own
  // frame. The world grid samples a rotated raster unevenly (some of its
  // cells are read twice, some never), so the claim alone would leave crust
  // behind under other plates and holes inside its own. Here every cell is
  // visited: crust lying under another plate subducts, holes are closed.
  _reconcile() {
    const { grid, plates, owner, local } = this;
    const { dirs, nbr, count: M } = grid;
    for (let pi = 0; pi < plates.length; pi++) {
      const plate = plates[pi], R = plate.R, mask = plate.mask;
      for (let k = 0; k < M; k++) {
        if (mask[k]) {
          const x = dirs[k * 3], y = dirs[k * 3 + 1], z = dirs[k * 3 + 2];
          const c = grid.cellOf(R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z);
          const o = owner[c];
          if (o === pi || o < 0) continue;
          const upper = plates[o], K = local[c];
          if (!upper.mask[K] || this._above(plate, k, upper, K)) continue;
          this._subduct(upper, K, plate, k, c);
        } else {
          let edge = false;
          for (let j = 0; j < 4; j++) { const t = nbr[k * 8 + j]; if (t >= 0 && mask[t]) { edge = true; break; } }
          if (!edge) continue;
          const x = dirs[k * 3], y = dirs[k * 3 + 1], z = dirs[k * 3 + 2];
          const c = grid.cellOf(R[0] * x + R[1] * y + R[2] * z, R[3] * x + R[4] * y + R[5] * z, R[6] * x + R[7] * y + R[8] * z);
          if (owner[c] === pi) this._accrete(plate, k, x, y, z, true);
        }
      }
    }
  }

  // the crust of `lower` at its cell k goes under `upper` (at its cell K), at world cell c
  _subduct(upper, K, lower, k, c) {
    const { grid, rng } = this;
    const dirs = grid.dirs;
    lower.mask[k] = 0;
    lower.count--;

    // relative velocity of the lower plate at this point: how fast, and which
    // way is "inland" on the upper plate
    const d = _d; d[0] = dirs[c * 3]; d[1] = dirs[c * 3 + 1]; d[2] = dirs[c * 3 + 2];
    const dw = _dw;
    for (let i = 0; i < 3; i++) dw[i] = lower.w[i] - upper.w[i];
    const v = cross(dw, d, _v);
    const speed = Math.hypot(v[0], v[1], v[2]);
    // Is the lower plate really heading under the upper one? Two rotated
    // rasters also overlap by a cell along ridges and transform faults:
    // that crust is dropped without building anything.
    const R = upper.R;
    const vx = R[0] * v[0] + R[3] * v[1] + R[6] * v[2], vy = R[1] * v[0] + R[4] * v[1] + R[7] * v[2], vz = R[2] * v[0] + R[5] * v[1] + R[8] * v[2];
    let ix = 0, iy = 0, iz = 0;
    for (let j = 0; j < 8; j++) {
      const t = grid.nbr[K * 8 + j];
      if (t < 0 || !upper.mask[t]) continue;
      ix += dirs[t * 3] - dirs[K * 3]; iy += dirs[t * 3 + 1] - dirs[K * 3 + 1]; iz += dirs[t * 3 + 2] - dirs[K * 3 + 2];
    }
    const inward = Math.hypot(ix, iy, iz);
    const closing = inward > grid.cellAngle * 0.5 && speed > 1e-9 ? (vx * ix + vy * iy + vz * iz) / (inward * speed) : 1;
    if (lower.cont[k]) lower.contCount--;
    if (closing < 0.2) return;
    if (!lower.cont[k]) this._trenchNow[c] = 1;
    // uplift per km of convergence: one event consumes one cell
    const cells = grid.cellAngle / 0.0123;   // 1 at 128 cells per face
    const rate = Math.min(1.8, 0.35 + 0.65 * speed / this.speed) * cells * Math.min(1, closing * 1.5);

    let gain, max, rough;
    if (lower.cont[k]) {
      gain = (0.85 + 0.3 * Math.max(0, lower.h[k])) * rate;
      max = COLLISION_MAX; rough = 1;
      const key = upper.id < lower.id ? upper.id * 65536 + lower.id : lower.id * 65536 + upper.id;
      const pair = this._pairs.get(key);
      if (pair) { pair.now++; pair.total++; }
      else this._pairs.set(key, { a: upper.id, b: lower.id, now: 1, total: 1 });
    } else if (upper.cont[K]) {
      gain = 0.42 * rate; max = CORDILLERA_MAX; rough = 0.8;
    } else {
      gain = 0.3 * rate; max = ARC_MAX; rough = 0.55;
    }
    this._uplift(upper, K, gain * 0.4, max, rough);
    if (speed > 1e-9) {
      // the range rises some way inland of the trench
      const reach = grid.cellAngle * (1.1 + 2.4 * rng()) / speed;
      const px = d[0] + v[0] * reach, py = d[1] + v[1] * reach, pz = d[2] + v[2] * reach;
      const k2 = grid.cellOf(R[0] * px + R[3] * py + R[6] * pz, R[1] * px + R[4] * py + R[7] * pz, R[2] * px + R[5] * py + R[8] * pz);
      this._uplift(upper, k2, gain * 0.6, max, rough);
    }
  }

  _uplift(plate, k, gain, max, rough) {
    if (!plate.mask[k]) return;
    if (plate.cont[k]) {
      plate.h[k] += gain * Math.max(0, 1 - Math.max(plate.h[k] - this.seaLevel, 0) / max);
    } else {
      // volcanic arc: builds up from the sea floor; once it stands near the
      // surface it is new continental crust
      const base = oceanDepth(plate.age[k]);
      plate.h[k] += gain * 2.4;
      const e = base + plate.h[k];
      if (e > this.seaLevel - 0.1) {
        plate.cont[k] = 1;
        plate.contCount++;
        plate.h[k] = Math.min(e, this.seaLevel + ARC_MAX);
      }
    }
    plate.orog[k] = Math.min(1, plate.orog[k] + 0.22 * rough);
  }

  // divergent boundaries: world cells no plate covers get new ocean floor,
  // accreted to whichever plate is nearest (so ridges spread both ways)
  _fillGaps() {
    const { grid, plates, owner, local, boundary } = this;
    const { nbr, dirs, count: M } = grid;
    const gaps = this._gaps, assign = this._assign, seam = this._seam;
    let n = 0;
    for (let c = 0; c < M; c++) if (owner[c] < 0) gaps[n++] = c;
    let flip = this.stepIndex & 1;
    while (n > 0) {
      let progress = 0;
      for (let g = 0; g < n; g++) {
        const c = gaps[g];
        let pick = -1, around = 0, same = 1;
        for (let j = 0; j < 4; j++) {
          const t = nbr[c * 8 + ((j + flip) & 3)];
          if (t >= 0 && owner[t] >= 0) { pick = owner[t]; if (((c + j) & 1) === flip) break; }
        }
        for (let j = 0; j < 8 && pick >= 0; j++) {
          const t = nbr[c * 8 + j];
          if (t < 0 || owner[t] < 0) continue;
          around++;
          if (owner[t] !== pick) same = 0;
        }
        // (a hole with one plate all around it is a seam, not a ridge)
        seam[g] = same && around >= 6 ? 1 : 0;
        assign[g] = pick;
        if (pick >= 0) progress++;
      }
      if (!progress) {
        // nothing around (a whole region lost its plates): give it to the first plate
        for (let g = 0; g < n; g++) assign[g] = 0;
      }
      let rest = 0;
      for (let g = 0; g < n; g++) {
        const c = gaps[g], p = assign[g];
        if (p < 0) { gaps[rest++] = c; continue; }
        const plate = plates[p], R = plate.R;
        const x = dirs[c * 3], y = dirs[c * 3 + 1], z = dirs[c * 3 + 2];
        const lx = R[0] * x + R[3] * y + R[6] * z, ly = R[1] * x + R[4] * y + R[7] * z, lz = R[2] * x + R[5] * y + R[8] * z;
        const k = grid.cellOf(lx, ly, lz);
        if (!plate.mask[k]) this._accrete(plate, k, lx, ly, lz, seam[g] === 1);
        owner[c] = p;
        local[c] = k;
        boundary[c] = 2;
      }
      n = rest;
      flip ^= 1;
    }
  }

  // new crust at a plate's cell k (local direction lx, ly, lz). patch: the
  // cell is a sampling hole, never a ridge
  _accrete(plate, k, lx, ly, lz, patch = false) {
    const nbr = this.grid.nbr;
    const { mask, h, age, cont, orog, cap } = plate;
    // a hole inside the plate's own crust (the rotated grids never line up
    // exactly) is patched from around it; only a real edge gets fresh crust
    let filled = 0, sh = 0, sa = 0, sc = 0, so = 0;
    for (let j = 0; j < 8; j++) {
      const t = nbr[k * 8 + j];
      if (t < 0 || !mask[t]) continue;
      filled++; sh += h[t]; sa += age[t]; sc += cont[t]; so += orog[t];
    }
    mask[k] = 1;
    plate.count++;
    if (filled >= 5 || (patch && filled > 0)) {
      const isCont = sc * 2 > filled;
      cont[k] = isCont ? 1 : 0;
      if (isCont) plate.contCount++;
      // (mixed neighbours: heights of the other crust type do not apply)
      h[k] = sc === 0 || sc === filled ? sh / filled : isCont ? 0.1 : 0;
      age[k] = sa / filled;
      orog[k] = so / filled;
    } else {
      cont[k] = 0; h[k] = 0; age[k] = 0; orog[k] = 0;
    }
    // (the new cell lies outside the cap: it is now the farthest one)
    const d = lx * cap[0] + ly * cap[1] + lz * cap[2];
    if (d < cap[3]) this._setCap(plate, d);
  }

  // mantle plumes, fixed while the plates slide over them: island chains
  _hotspots(dt) {
    const { grid, plates, owner, local } = this;
    for (const spot of this.hotspots) {
      const c = grid.cellOf(spot[0], spot[1], spot[2]);
      const p = owner[c];
      if (p < 0) continue;
      const plate = plates[p], k = local[c];
      if (!plate.mask[k]) continue;
      if (plate.cont[k]) {
        plate.h[k] += 0.012 * dt * Math.max(0, 1 - (plate.h[k] - this.seaLevel) / 2.2);
      } else {
        const e = oceanDepth(plate.age[k]) + plate.h[k];
        const top = this.seaLevel + 0.45;
        if (e < top) plate.h[k] += Math.min(1, dt * 0.6) * (top - e);
      }
    }
  }

  // what happens to crust as it ages, in each plate's own frame
  _evolveCrust(dt) {
    const { grid, erosion } = this;
    const { nbr, dirs, count: M } = grid;
    const wear = 0.0017 * erosion * dt;
    const spread = Math.min(0.12, 0.028 * dt);
    const orogDecay = Math.exp(-dt / 45);
    const seamountDecay = Math.exp(-dt / 55);
    const recentre = this.stepIndex % 16 === 0;
    const sea = this.seaLevel;
    for (const plate of this.plates) {
      const { mask, h, age, cont, orog, cap, sum, contSum } = plate;
      let minDot = 1, sx = 0, sy = 0, sz = 0, cx = 0, cy = 0, cz = 0;
      for (let k = 0; k < M; k++) {
        if (!mask[k]) continue;
        age[k] += dt;
        orog[k] *= orogDecay;
        const dx = dirs[k * 3], dy = dirs[k * 3 + 1], dz = dirs[k * 3 + 2];
        if (cont[k]) {
          let e = h[k];
          // ranges spread out and wear down, the faster the higher they stand
          let s = 0, n = 0;
          for (let j = 0; j < 4; j++) {
            const t = nbr[k * 8 + j];
            if (t >= 0 && mask[t] && cont[t]) { s += h[t]; n++; }
          }
          if (n) e += (s / n - e) * spread;
          // specks of land with no continent around them wash away
          const rel = e - sea;
          if (n < 2 && rel > -0.1 && rel < 0.8) e -= 0.006 * dt * (2 - n);
          if (rel > 0) e -= wear * rel * rel;
          // drowned margins silt up toward a shallow shelf
          else if (rel < -0.12) e += Math.min(1, 0.006 * dt) * (-0.12 - rel);
          h[k] = e;
          cx += dx; cy += dy; cz += dz;
        } else {
          h[k] *= seamountDecay;
          // a pocket of sea floor shut inside a continent fills with sediment
          let land = 0, s = 0, inside = 1;
          for (let j = 0; j < 8; j++) {
            const t = nbr[k * 8 + j];
            if (t < 0) continue;
            if (!mask[t]) { inside = 0; break; }
            if (cont[t]) { land++; s += h[t]; }
          }
          if (inside && land >= 5) {
            cont[k] = 1;
            plate.contCount++;
            h[k] = Math.min(s / land, sea - 0.05);
          }
        }
        sx += dx; sy += dy; sz += dz;
        const d = dx * cap[0] + dy * cap[1] + dz * cap[2];
        if (d < minDot) minDot = d;
      }
      sum[0] = sx; sum[1] = sy; sum[2] = sz;
      contSum[0] = cx; contSum[1] = cy; contSum[2] = cz;
      if (recentre) this._refreshCap(plate, true);
      else this._setCap(plate, minDot);
    }
  }

  // world view of the crust: elevation, age, type, plate
  _compose(initial) {
    const { grid, plates, owner, local, elev, age, cont, orog, plateId } = this;
    const M = grid.count;
    if (initial) {
      for (let p = 0; p < plates.length; p++) {
        const mask = plates[p].mask;
        for (let c = 0; c < M; c++) if (mask[c]) { owner[c] = p; local[c] = c; }
      }
    }
    for (let c = 0; c < M; c++) {
      const plate = plates[owner[c]], k = local[c];
      const isCont = plate.cont[k];
      cont[c] = isCont;
      age[c] = plate.age[k];
      orog[c] = plate.orog[k];
      elev[c] = isCont ? plate.h[k] : oceanDepth(plate.age[k]) + plate.h[k];
      plateId[c] = plate.id & 255;
    }
    // Sea level follows the crust: as continents spread over their shelves
    // or pile up into ranges the ocean basins change volume, and the sea
    // settles where the land keeps its share of the surface.
    const bins = this._bins ??= new Float64Array(400);
    bins.fill(0);
    let above = 0, total = 0;
    const area = grid.area;
    for (let c = 0; c < M; c++) {
      const e = elev[c], a = area[c];
      total += a;
      if (e >= 1) above += a;
      else if (e > -1) bins[((e + 1) * 200) | 0] += a;
    }
    let level = -1;
    const want = this.land * total;
    for (let b = 399; b >= 0; b--) {
      above += bins[b];
      if (above >= want) { level = b / 200 - 1 + 0.0025; break; }
    }
    this.seaLevel = initial ? level : this.seaLevel + (level - this.seaLevel) * 0.25;
    for (let c = 0; c < M; c++) elev[c] -= this.seaLevel;

    // trenches: the ocean floor bends down where it dives under another plate
    const { trench, _trenchNow: now } = this;
    const nbr = grid.nbr;
    for (let c = 0; c < M; c++) trench[c] *= 0.72;
    for (let c = 0; c < M; c++) {
      if (!now[c]) continue;
      now[c] = 0;
      for (let j = 0; j < 4; j++) {
        const t = nbr[c * 8 + j];
        if (t >= 0 && owner[t] !== owner[c] && !cont[t]) trench[t] = 1;
      }
    }
    for (let c = 0; c < M; c++) if (trench[c] > 0.02 && !cont[c]) elev[c] = Math.max(-8.5, elev[c] - 2.6 * trench[c]);
  }

  // ------------------------------------------------------- plate life cycle
  _reorganise(dt) {
    const { plates, rng } = this;
    const M = this.grid.count;
    const before = plates.length;
    let changed = false;

    // colliding continents brake each other, then weld into one plate
    let merge = null;
    for (const [key, pair] of this._pairs) {
      const a = plates.find((p) => p.id === pair.a), b = plates.find((p) => p.id === pair.b);
      if (!a || !b) { this._pairs.delete(key); continue; }
      if (pair.now > 0) {
        const front = pair.now / this.grid.n;          // share of a face width in collision this step
        const blend = Math.min(0.3, front * 0.5);
        const wa = b.count / (a.count + b.count), wb = 1 - wa;
        for (let i = 0; i < 3; i++) {
          const diff = a.w[i] - b.w[i];
          a.w[i] -= diff * blend * wa; b.w[i] += diff * blend * wb;
          a.target[i] -= (a.target[i] - b.target[i]) * blend * wa * 0.5;
          b.target[i] += (a.target[i] - b.target[i]) * blend * wb * 0.5;
        }
      }
      pair.now = 0;
      pair.total *= Math.exp(-dt / 60);
      if (pair.total > this.grid.n * 6 && !merge) merge = [a, b, key];
      else if (pair.total < 0.5) this._pairs.delete(key);
    }
    if (merge && plates.length > this.minPlates) {
      const [a, b, key] = merge;
      this._pairs.delete(key);
      const [into, from] = a.count >= b.count ? [a, b] : [b, a];
      this._merge(into, from);
      this.events.push({ t: this.time, type: 'collision', plates: [into.id, from.id] });
    }

    // plates that were swallowed whole
    for (let i = plates.length - 1; i >= 0; i--) {
      if (plates[i].count < 6 && plates.length > 2) {
        this.events.push({ t: this.time, type: 'subducted', plates: [plates[i].id] });
        plates.splice(i, 1);
      }
    }

    // break-up: a big continent traps the mantle's heat and eventually rifts
    if (plates.length < this.maxPlates) {
      let candidate = null, weight = 0;
      for (const plate of plates) {
        if (this.time - plate.lastRift < 45 || plate.count < M * 0.03) continue;
        const contShare = plate.contCount / M;
        let w = contShare > 0.05 ? (contShare / 0.12) ** 2 : 0;
        // fewer plates than the world started with: the big ones break up
        if (plates.length < this.targetPlates) w += (plate.count / M) * (this.targetPlates - plates.length) * 3;
        w *= dt / 130;
        if (rng() < w && w > weight) { candidate = plate; weight = w; }
      }
      if (candidate && this._rift(candidate)) {
        changed = true;
        this.events.push({ t: this.time, type: 'rift', plates: [candidate.id, plates[plates.length - 1].id] });
      }
    }
    // owner indices refer to the plate list as it was when the step began
    if (changed || plates.length !== before) this._rebindOwners();
  }

  _rift(plate) {
    const { grid, rng, noise } = this;
    const { dirs, count: M } = grid;
    const src = plate.contCount > plate.count * 0.15 ? plate.contSum : plate.sum;
    const centre = normalize([src[0], src[1], src[2]]);
    const normal = normalize(cross(centre, rng.unit(), [0, 0, 0]));
    const off = rng.range(0, 60);
    const side = new Uint8Array(M);
    let moved = 0;
    for (let k = 0; k < M; k++) {
      if (!plate.mask[k]) continue;
      const x = dirs[k * 3], y = dirs[k * 3 + 1], z = dirs[k * 3 + 2];
      // a wandering fracture, not a clean great circle
      const s = x * normal[0] + y * normal[1] + z * normal[2] + 0.2 * noise.fbm(x * 2.4 + off, y * 2.4, z * 2.4, 3);
      if (s > 0) { side[k] = 1; moved++; }
    }
    if (moved < plate.count * 0.2 || moved > plate.count * 0.8) return false;

    const half = this._newPlate();
    half.R.set(plate.R);
    for (let k = 0; k < M; k++) {
      if (!side[k]) continue;
      half.mask[k] = 1; half.h[k] = plate.h[k]; half.age[k] = plate.age[k];
      half.cont[k] = plate.cont[k]; half.orog[k] = plate.orog[k];
      half.count++;
      if (plate.cont[k]) { half.contCount++; plate.contCount--; }
      plate.mask[k] = 0;
      plate.count--;
    }
    // the two halves part across the fracture: opposite spins about the
    // axis that moves the centre along the fracture's normal
    const R = plate.R;
    const cw = [R[0] * centre[0] + R[1] * centre[1] + R[2] * centre[2], R[3] * centre[0] + R[4] * centre[1] + R[5] * centre[2], R[6] * centre[0] + R[7] * centre[1] + R[8] * centre[2]];
    const nw = [R[0] * normal[0] + R[1] * normal[1] + R[2] * normal[2], R[3] * normal[0] + R[4] * normal[1] + R[5] * normal[2], R[6] * normal[0] + R[7] * normal[1] + R[8] * normal[2]];
    const axis = normalize(cross(cw, nw, [0, 0, 0]));
    const push = this.speed * rng.range(0.35, 0.6);
    for (let i = 0; i < 3; i++) {
      half.w[i] = plate.w[i] + axis[i] * push; half.target[i] = half.w[i];
      plate.w[i] -= axis[i] * push; plate.target[i] = plate.w[i];
    }
    half.retarget = plate.retarget = this.time + rng.range(60, 120);
    half.lastRift = plate.lastRift = this.time;
    this._refreshCap(plate, true);
    this._refreshCap(half, true);
    this.plates.push(half);
    return true;
  }

  // weld `from` onto `into`: its crust is re-read into the other plate's frame
  _merge(into, from) {
    const { grid } = this;
    const { dirs, count: M } = grid;
    const A = into.R, B = from.R;
    // T = B^T A: into-local -> from-local
    const T = new Float64Array(9);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) T[r * 3 + c] = B[r] * A[c] + B[3 + r] * A[3 + c] + B[6 + r] * A[6 + c];
    const total = into.count + from.count;
    for (let i = 0; i < 3; i++) {
      into.w[i] = (into.w[i] * into.count + from.w[i] * from.count) / total;
      into.target[i] = (into.target[i] * into.count + from.target[i] * from.count) / total;
    }
    for (let k = 0; k < M; k++) {
      if (into.mask[k]) continue;
      const x = dirs[k * 3], y = dirs[k * 3 + 1], z = dirs[k * 3 + 2];
      const t = grid.cellOf(T[0] * x + T[1] * y + T[2] * z, T[3] * x + T[4] * y + T[5] * z, T[6] * x + T[7] * y + T[8] * z);
      if (!from.mask[t]) continue;
      into.mask[k] = 1; into.h[k] = from.h[t]; into.age[k] = from.age[t];
      into.cont[k] = from.cont[t]; into.orog[k] = from.orog[t];
      into.count++;
      if (from.cont[t]) into.contCount++;
    }
    into.lastRift = this.time;   // a fresh suture holds for a while
    this.plates.splice(this.plates.indexOf(from), 1);
    this._refreshCap(into, true);
  }

  // after a plate list change: owner indices refer to the old list
  _rebindOwners() {
    const { grid, plates, owner, local } = this;
    const { dirs, count: M } = grid;
    for (let c = 0; c < M; c++) {
      const x = dirs[c * 3], y = dirs[c * 3 + 1], z = dirs[c * 3 + 2];
      let found = -1, k = 0;
      for (let p = 0; p < plates.length && found < 0; p++) {
        const R = plates[p].R;
        k = grid.cellOf(R[0] * x + R[3] * y + R[6] * z, R[1] * x + R[4] * y + R[7] * z, R[2] * x + R[5] * y + R[8] * z);
        if (plates[p].mask[k]) found = p;
      }
      if (found >= 0) { owner[c] = found; local[c] = k; }
      else { owner[c] = Math.min(Math.max(owner[c], 0), plates.length - 1); }
    }
  }

  // ------------------------------------------------------------------ views
  /**
   * Plate boundary kind per world cell, from the plates' relative motion:
   * 0 none, 1 convergent, 2 divergent, 3 transform.
   */
  boundaries(out = new Uint8Array(this.grid.count)) {
    const { grid, plates, owner } = this;
    const { nbr, dirs, count: M } = grid;
    const n = [0, 0, 0], dw = [0, 0, 0], v = [0, 0, 0], d = [0, 0, 0];
    const threshold = this.speed * 0.12;
    for (let c = 0; c < M; c++) {
      let kind = 0;
      const a = plates[owner[c]];
      for (let j = 0; j < 4 && !kind; j++) {
        const t = nbr[c * 8 + j];
        if (t < 0 || owner[t] === owner[c]) continue;
        const b = plates[owner[t]];
        if (!a || !b) continue;
        for (let i = 0; i < 3; i++) { d[i] = dirs[c * 3 + i]; n[i] = dirs[t * 3 + i] - d[i]; dw[i] = a.w[i] - b.w[i]; }
        normalize(n);
        cross(dw, d, v);
        const closing = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
        kind = closing > threshold ? 1 : closing < -threshold ? 2 : 3;
      }
      out[c] = kind;
    }
    return out;
  }

  /** Surface velocity (rad / Myr) of the plate under a world cell. */
  velocityAt(c, out = [0, 0, 0]) {
    const plate = this.plates[this.owner[c]];
    const dirs = this.grid.dirs;
    _d[0] = dirs[c * 3]; _d[1] = dirs[c * 3 + 1]; _d[2] = dirs[c * 3 + 2];
    return cross(plate.w, _d, out);
  }
}

function orthonormalize(R) {
  // Gram-Schmidt on the columns
  const c0 = normalize([R[0], R[3], R[6]]);
  let c1 = [R[1], R[4], R[7]];
  const d = c0[0] * c1[0] + c0[1] * c1[1] + c0[2] * c1[2];
  c1 = normalize([c1[0] - d * c0[0], c1[1] - d * c0[1], c1[2] - d * c0[2]]);
  const c2 = cross(c0, c1, [0, 0, 0]);
  R[0] = c0[0]; R[3] = c0[1]; R[6] = c0[2];
  R[1] = c1[0]; R[4] = c1[1]; R[7] = c1[2];
  R[2] = c2[0]; R[5] = c2[1]; R[8] = c2[2];
}

const _m = new Float64Array(9);
const _d = [0, 0, 0], _dw = [0, 0, 0], _v = [0, 0, 0];
