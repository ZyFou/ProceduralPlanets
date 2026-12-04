// ============================================================================
// Climate — a mean-annual climate for a given relief, cheap enough to rerun
// at every keyframe of the simulation:
//
//   temperature  insolation by latitude, continental interiors (hotter in
//                the tropics, colder toward the poles), cooling with altitude;
//   winds        the three circulation cells per hemisphere: trade winds,
//                westerlies, polar easterlies (and the calm belts between);
//   rain         moisture evaporates from warm seas, rides the winds inland
//                and rains out: more where air rises (the equator, the storm
//                tracks, windward slopes), less where it sinks (the
//                subtropical highs, the lee of ranges). Cold air holds less.
//
// Temperatures in degrees C, precipitation in mm / year, elevations in km.
// ============================================================================

const PLANET_KM = 6371;
const LAPSE = 6.5;   // degrees C per km of altitude

/** Whittaker-style biome classes (index = id in the biome maps). */
export const BIOMES = [
  { id: 'ocean', label: 'Ocean', color: [22, 58, 110] },
  { id: 'seaIce', label: 'Sea ice', color: [214, 228, 238] },
  { id: 'iceSheet', label: 'Ice sheet', color: [240, 246, 250] },
  { id: 'tundra', label: 'Tundra', color: [150, 148, 118] },
  { id: 'taiga', label: 'Taiga', color: [52, 84, 62] },
  { id: 'steppe', label: 'Steppe', color: [156, 150, 96] },
  { id: 'temperateForest', label: 'Temperate forest', color: [58, 104, 52] },
  { id: 'temperateRainforest', label: 'Temperate rainforest', color: [34, 80, 56] },
  { id: 'shrubland', label: 'Shrubland', color: [150, 132, 84] },
  { id: 'desert', label: 'Desert', color: [214, 184, 132] },
  { id: 'savanna', label: 'Savanna', color: [164, 150, 76] },
  { id: 'tropicalForest', label: 'Tropical forest', color: [44, 110, 44] },
  { id: 'rainforest', label: 'Rainforest', color: [18, 82, 34] },
  { id: 'alpine', label: 'Alpine', color: [128, 122, 116] },
];
const B = Object.fromEntries(BIOMES.map((b, i) => [b.id, i]));

/** Moisture index 0..1 the surface shader's biome grid reads: rain against evaporative demand. */
export function moistureIndex(precip, tempC) {
  return precip / (precip + 300 + 34 * Math.max(tempC, 0));
}

/**
 * Biome of a place: elevation (km, <= 0 sea), sea-level temperature (C),
 * precipitation (mm / year).
 */
export function classifyBiome(elev, seaTemp, precip) {
  if (elev <= 0) return seaTemp < -4 ? B.seaIce : B.ocean;
  const t = seaTemp - LAPSE * elev;
  if (t < -11) return B.iceSheet;
  if (elev > 3.4 && t < 4) return B.alpine;
  if (t < -1) return B.tundra;
  const m = moistureIndex(precip, t);
  if (t < 6) return m < 0.3 ? B.steppe : B.taiga;
  if (t < 19) {
    if (m < 0.2) return B.desert;
    if (m < 0.36) return t > 12 ? B.shrubland : B.steppe;
    return m < 0.66 ? B.temperateForest : B.temperateRainforest;
  }
  if (m < 0.2) return B.desert;
  if (m < 0.42) return B.savanna;
  return m < 0.62 ? B.tropicalForest : B.rainforest;
}

export class Climate {
  constructor(grid) {
    this.grid = grid;
    const M = grid.count;
    /** Mean annual temperature reduced to sea level (C). */
    this.temp = new Float32Array(M);
    /** Precipitation (mm / year). */
    this.precip = new Float32Array(M);
    /** Distance to the coast (km): > 0 inland, < 0 offshore. */
    this.coast = new Float32Array(M);
    this._humid = new Float32Array(M);
    this._next = new Float32Array(M);
    this._rate = new Float32Array(M);
    this._queue = new Int32Array(M);
    this._buildWinds();
  }

  // prevailing winds by latitude, and for each cell where its air comes from
  // (a bilinear footprint two cells upwind)
  _buildWinds() {
    const { grid } = this;
    const { dirs, count: M } = grid;
    this._upIndex = new Int32Array(M * 4);
    this._upWeight = new Float32Array(M * 4);
    this._lift = new Float32Array(M);
    const o = new Float64Array(8);
    const reach = grid.cellAngle * 2;
    for (let c = 0; c < M; c++) {
      const x = dirs[c * 3], y = dirs[c * 3 + 1], z = dirs[c * 3 + 2];
      const lat = Math.asin(Math.max(-1, Math.min(1, y)));
      const a = Math.abs(lat), deg = a * 180 / Math.PI;
      // zonal: easterly trades (0-30), westerlies (30-60), weak polar easterlies
      const u = a < Math.PI / 3 ? -Math.cos(3 * a) : -0.45 * Math.sin((a - Math.PI / 3) * 3);
      // meridional: toward the equator in the trades and polar cells, poleward in the westerlies
      const v = -Math.sign(lat) * Math.sin(6 * a) * 0.38;
      const h = Math.hypot(x, z);
      let ex = 0, ey = 0, ez = 0, nx = 0, ny = 0, nz = 0;
      if (h > 1e-6) {
        ex = -z / h; ez = x / h;                    // east
        nx = -y * x / h; ny = h; nz = -y * z / h;   // north
      }
      const wx = u * ex + v * nx, wy = u * ey + v * ny, wz = u * ez + v * nz;
      grid.bilinear(x - wx * reach, y - wy * reach, z - wz * reach, o);
      for (let k = 0; k < 4; k++) { this._upIndex[c * 4 + k] = o[k]; this._upWeight[c * 4 + k] = o[4 + k]; }
      // where the circulation lifts the air (rain) or sinks it (clear skies)
      const itcz = Math.exp(-((deg / 9) ** 2));
      const highs = Math.exp(-(((deg - 27) / 7.5) ** 2));
      const storms = Math.exp(-(((deg - 52) / 13) ** 2));
      this._lift[c] = 0.03 * (1 + 3.2 * itcz + 1.7 * storms) * (1 - 0.72 * highs);
    }
  }

  /**
   * @param {Float32Array} elev  km, sea level 0
   * @param {object} options     temperature: global offset (C), rainfall: multiplier
   */
  compute(elev, { temperature = 0, rainfall = 1 } = {}) {
    const { grid, temp, precip, coast } = this;
    const { dirs, nbr, area, count: M } = grid;
    const cellKm = grid.cellAngle * PLANET_KM;

    // -- distance to the coast (breadth-first from the shoreline) ------------
    const queue = this._queue;
    let head = 0, tail = 0;
    coast.fill(0);
    for (let c = 0; c < M; c++) {
      const land = elev[c] > 0;
      for (let j = 0; j < 4; j++) {
        const t = nbr[c * 8 + j];
        if (t >= 0 && (elev[t] > 0) !== land) { coast[c] = land ? 0.5 : -0.5; queue[tail++] = c; break; }
      }
    }
    while (head < tail) {
      const c = queue[head++];
      const step = coast[c] > 0 ? 1 : -1;
      if (Math.abs(coast[c]) > 60) continue;
      for (let j = 0; j < 4; j++) {
        const t = nbr[c * 8 + j];
        if (t >= 0 && coast[t] === 0) { coast[t] = coast[c] + step; queue[tail++] = t; }
      }
    }
    for (let c = 0; c < M; c++) {
      // (cells the search never reached: a world of only land or only sea)
      if (coast[c] === 0) coast[c] = elev[c] > 0 ? 60 : -60;
      coast[c] *= cellKm;
    }

    // -- temperature -----------------------------------------------------------
    for (let c = 0; c < M; c++) {
      const s = Math.abs(dirs[c * 3 + 1]);
      let t = 28 - 50 * Math.pow(s, 3.6) + temperature;
      if (coast[c] > 0) {
        // interiors: no sea to steady them
        const inland = Math.min(1, coast[c] / 1500);
        t += inland * (4.5 - 11 * s);
      }
      temp[c] = t;
    }
    grid.blur(temp, 0.6, this._next);
    grid.blur(temp, 0.6, this._next);

    // -- rain ------------------------------------------------------------------
    const humid = this._humid, next = this._next, rate = this._rate;
    const upI = this._upIndex, upW = this._upWeight, lift = this._lift;
    humid.fill(0.4);
    precip.fill(0);
    const steps = Math.max(24, Math.round(grid.n * 0.55));
    const tail8 = Math.max(1, Math.round(steps * 0.25));   // rain = the mean of the last steps (settled)
    for (let c = 0; c < M; c++) {
      const a = c * 4;
      const up = Math.max(elev[upI[a]], 0) * upW[a] + Math.max(elev[upI[a + 1]], 0) * upW[a + 1]
        + Math.max(elev[upI[a + 2]], 0) * upW[a + 2] + Math.max(elev[upI[a + 3]], 0) * upW[a + 3];
      const rise = Math.max(elev[c], 0) - up;
      // windward slopes wring the air out; the lee side is dry
      rate[c] = Math.min(0.92, Math.max(0.006, lift[c] * (rise < 0 ? 1 - 0.75 * Math.min(1, -rise / 0.5) : 1) + 0.45 * Math.min(1, Math.max(0, rise) / 0.9)));
    }
    for (let i = 0; i < steps; i++) {
      const record = i >= steps - tail8;
      for (let c = 0; c < M; c++) {
        const a = c * 4;
        const h = humid[upI[a]] * upW[a] + humid[upI[a + 1]] * upW[a + 1] + humid[upI[a + 2]] * upW[a + 2] + humid[upI[a + 3]] * upW[a + 3];
        const e = elev[c];
        const surface = temp[c] - LAPSE * Math.max(e, 0);
        // what the air can hold roughly doubles every 11 degrees
        const hold = Math.exp(0.062 * (surface - 25));
        let p = h * rate[c];
        // warm ground under moist air: showers build up on their own, so
        // sea air waters the land it blows over, mountains or not
        if (e > 0) p += h * 0.07 * Math.min(1, Math.max(0, h / Math.max(hold, 1e-3) - 0.3) * 1.6);
        if (h - p > hold) p += (h - p - hold) * 0.7;
        let gain;
        if (e <= 0) gain = (temp[c] < -4 ? 0.02 : 0.11) * Math.min(1.3, Math.exp(0.062 * (temp[c] - 25))) * Math.max(0, 1.15 - h / Math.max(hold, 1e-3) * 0.35);
        else gain = p * 0.58;   // much of the rain goes back up from soil and plants
        next[c] = Math.max(0, h - p + gain);
        if (record) precip[c] += p;
      }
      humid.set(next);
    }
    // scale to an Earth-like global mean
    let sum = 0, weight = 0;
    for (let c = 0; c < M; c++) { sum += precip[c] * area[c]; weight += area[c]; }
    const scale = sum > 0 ? (1000 * rainfall) / (sum / weight) : 0;
    for (let c = 0; c < M; c++) precip[c] *= scale;
    grid.blur(precip, 0.5, this._next);
    return this;
  }
}
