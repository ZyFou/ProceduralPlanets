// ============================================================================
// Fluvial erosion at planet scale: rain runs downhill, gathers into rivers,
// and the rivers cut the relief (stream power law: the cut grows with the
// discharge and the slope).
//
//   route()  Priority-Flood (Barnes et al. 2014) from the sea: every land
//            cell gets a path to the ocean, closed basins are filled into
//            lakes, and the discharge is summed down the drainage tree.
//   erode()  implicit stream-power step (Braun & Willett 2013), solved from
//            the river mouths upstream, so it is stable at any step size.
//
// Elevations in km, sea level at 0.
// ============================================================================

const PLANET_KM = 6371;

export class Eroder {
  constructor(grid) {
    this.grid = grid;
    const M = grid.count;
    this.filled = new Float32Array(M);
    this.receiver = new Int32Array(M);
    /** Land cells from the coasts upstream (every receiver precedes its donors). */
    this.order = new Int32Array(M);
    this.landCount = 0;
    /** Discharge: upstream area, rain-weighted, in cells. */
    this.flow = new Float32Array(M);
    this._seen = new Uint8Array(M);
    this._heapKey = new Float32Array(M);
    this._heapVal = new Int32Array(M);
    this._heapSize = 0;
    this.cellKm = grid.cellAngle * PLANET_KM;
  }

  _push(key, val) {
    const keys = this._heapKey, vals = this._heapVal;
    let i = this._heapSize++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent]; vals[i] = vals[parent];
      i = parent;
    }
    keys[i] = key; vals[i] = val;
  }

  _pop() {
    const keys = this._heapKey, vals = this._heapVal;
    const top = vals[0];
    const n = --this._heapSize;
    if (n > 0) {
      const key = keys[n], val = vals[n];
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= n) break;
        if (child + 1 < n && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= key) break;
        keys[i] = keys[child]; vals[i] = vals[child];
        i = child;
      }
      keys[i] = key; vals[i] = val;
    }
    return top;
  }

  /** Drainage of `elev`: fills this.filled / receiver / order / flow. `rain`: optional runoff weight per cell. */
  route(elev, rain = null) {
    const { grid, filled, receiver, order, flow } = this;
    const { nbr, nbrDist, area, count: M } = grid;
    const seen = this._seen;
    const eps = 2e-4 / grid.cellAngle;   // km of fall per radian across filled basins: lakes still drain
    seen.fill(0);
    this._heapSize = 0;
    let seeds = 0;
    for (let c = 0; c < M; c++) {
      if (elev[c] > 0) continue;
      seen[c] = 1;
      filled[c] = elev[c];
      receiver[c] = -1;
      // only the shore needs to enter the queue
      for (let j = 0; j < 8; j++) {
        const t = nbr[c * 8 + j];
        if (t >= 0 && elev[t] > 0) { this._push(0, c); seeds++; break; }
      }
    }
    if (!seeds) {
      // no sea at all: drain to the lowest point
      let low = 0;
      for (let c = 1; c < M; c++) if (elev[c] < elev[low]) low = c;
      seen[low] = 1; filled[low] = elev[low]; receiver[low] = -1;
      this._push(elev[low], low);
    }
    // the flood pops cells in rising order of their filled level: land cells
    // come out receivers first
    let n = 0;
    while (this._heapSize > 0) {
      const c = this._pop();
      if (elev[c] > 0) order[n++] = c;
      const level = Math.max(filled[c], 0);
      for (let j = 0; j < 8; j++) {
        const t = nbr[c * 8 + j];
        if (t < 0 || seen[t]) continue;
        seen[t] = 1;
        const f = Math.max(elev[t], level + eps * nbrDist[c * 8 + j]);
        filled[t] = f;
        this._push(f, t);
      }
    }
    this.landCount = n;

    // steepest way down the filled surface (the flood itself only knows which
    // neighbour it came from)
    for (let o = 0; o < n; o++) {
      const c = order[o];
      const here = filled[c];
      let best = -1, steep = 0;
      for (let j = 0; j < 8; j++) {
        const t = nbr[c * 8 + j];
        if (t < 0) continue;
        const drop = (here - Math.max(filled[t], 0)) / nbrDist[c * 8 + j];
        if (drop > steep) { steep = drop; best = t; }
      }
      receiver[c] = best;
    }

    for (let c = 0; c < M; c++) flow[c] = rain ? area[c] * rain[c] : area[c];
    for (let o = n - 1; o >= 0; o--) {
      const c = order[o], r = receiver[c];
      if (r >= 0) flow[r] += flow[c];
    }
  }

  /**
   * One erosion step on the routed drainage (call route() first).
   *   strength  stream power (0.03: gentle, 0.1: deep valleys)
   *   silt      share of each lake's depth filled with sediment
   *   creep     hillslope diffusion (rounds ridges and valley sides)
   */
  erode(elev, { strength = 0.05, silt = 0.5, creep = 0.04 } = {}) {
    const { grid, filled, receiver, order, flow, landCount } = this;
    const { nbr, nbrDist, count: M } = grid;
    // physical units so the result does not depend on the grid: discharge in
    // (100 km)^2 of catchment, distances in 100 km
    const areaUnit = (this.cellKm / 100) ** 2;
    const lengthUnit = PLANET_KM / 100;
    for (let o = 0; o < landCount; o++) {
      const c = order[o], r = receiver[c];
      if (r < 0) continue;
      if (filled[c] > elev[c] + 1e-4) {
        // under a lake: sediment settles, the basin floor rises
        elev[c] += (filled[c] - elev[c]) * silt;
        continue;
      }
      let j = 0;
      while (j < 8 && nbr[c * 8 + j] !== r) j++;
      const dx = nbrDist[c * 8 + j] * lengthUnit;
      const f = strength * Math.pow(flow[c] * areaUnit, 0.45) / dx;
      elev[c] = (elev[c] + f * Math.max(elev[r], 0)) / (1 + f);
    }
    if (creep > 0) {
      const scratch = (this._scratch ??= new Float32Array(M));
      for (let o = 0; o < landCount; o++) {
        const c = order[o];
        let sum = 0, w = 0;
        for (let k = 0; k < 8; k++) {
          const t = nbr[c * 8 + k];
          if (t < 0) continue;
          const wk = k < 4 ? 1 : 0.7;
          sum += Math.max(elev[t], 0) * wk; w += wk;
        }
        scratch[c] = elev[c] + (sum / w - elev[c]) * creep;
      }
      for (let o = 0; o < landCount; o++) { const c = order[o]; elev[c] = scratch[c]; }
    }
  }

  /** Discharge as a 0..1 river strength (0 below ~1e5 km2 of catchment, 1 for the great rivers). */
  riverStrength(c) {
    const km2 = this.flow[c] * this.cellKm * this.cellKm;
    return Math.min(1, Math.max(0, (Math.log10(Math.max(km2, 1)) - 5.0) / 1.4));
  }
}
