import { getSimGrid } from './SimGrid.js';
import { createRng, createNoise } from './simRandom.js';
import { Tectonics } from './Tectonics.js';
import { Eroder } from './Erosion.js';
import { Climate, moistureIndex } from './Climate.js';
import { ELEV_UNITS, encodeTemp, encodePrecip, encodeSimBake } from './simBake.js';
import { traceRivers } from './Rivers.js';

// ============================================================================
// PlanetSimulation — a planet grown from a seed instead of drawn from noise.
//
//   1. Tectonics: plates drift for hundreds of millions of years on a coarse
//      grid; continents collide, ranges rise and wear down, oceans open and
//      close. A keyframe (relief + climate + plates) is emitted along the
//      way, which is what the timeline plays back.
//   2. Relief: the final crust is resampled to a fine grid, with fractal
//      detail the coarse plates could not hold, and river erosion carves it:
//      valleys, drainage networks, filled basins.
//   3. Climate: temperature, winds and rainfall over that relief, hence the
//      biomes.
//   4. Bake: everything is written to latitude / longitude maps (see
//      simBake.js) that the terrain shader reads. Deterministic: the same
//      settings give the same planet.
//
// runSimulation() is a generator: it does the work in slices and yields
// progress, keyframes and finally the bake, so a caller can keep its thread
// responsive (simulatePlanet) or just drain it in a worker.
// ============================================================================

export const SIM_VERSION = 2;

export const SIM_QUALITY = {
  draft: { tect: 64, fine: 128, frames: 36 },
  standard: { tect: 96, fine: 256, frames: 48 },
  high: { tect: 128, fine: 512, frames: 60 },
};

export const SIM_DEFAULTS = Object.freeze({
  seed: 1337,
  plates: 12,          // tectonic plates at the start
  duration: 600,       // million years simulated
  land: 0.3,           // share of the surface that starts as land
  plateSpeed: 1,       // x Earth's plate speeds
  erosion: 1,          // river + weathering strength
  temperature: 0,      // global offset, degrees C
  rainfall: 1,         // x Earth's mean precipitation
  quality: 'standard', // draft | standard | high
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v, fallback, a, b) => (Number.isFinite(Number(v)) ? clamp(Number(v), a, b) : fallback);

/** Complete, clamped settings from any input (unknown keys are dropped). */
export function normalizeSimSettings(input = {}) {
  const d = SIM_DEFAULTS;
  return {
    seed: Number.isFinite(Number(input.seed)) ? Number(input.seed) >>> 0 : d.seed,
    plates: Math.round(num(input.plates, d.plates, 4, 24)),
    duration: Math.round(num(input.duration, d.duration, 50, 3000)),
    land: num(input.land, d.land, 0.08, 0.7),
    plateSpeed: num(input.plateSpeed, d.plateSpeed, 0.3, 2.5),
    erosion: num(input.erosion, d.erosion, 0, 2.5),
    temperature: num(input.temperature, d.temperature, -25, 25),
    rainfall: num(input.rainfall, d.rainfall, 0.2, 2.5),
    quality: Object.hasOwn(SIM_QUALITY, input.quality) ? input.quality : d.quality,
  };
}

/** Identity of a simulation's result: equal keys mean equal planets. */
export function simulationKey(input) {
  const s = normalizeSimSettings(input);
  const text = `${SIM_VERSION}|${s.seed}|${s.plates}|${s.duration}|${s.land}|${s.plateSpeed}|${s.erosion}|${s.temperature}|${s.rainfall}|${s.quality}`;
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 0x01000193);
    h2 = Math.imul(h2 + text.charCodeAt(i), 0x85ebca6b) ^ (h2 >>> 13);
  }
  return `sim${SIM_VERSION}-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

// ---------------------------------------------------------------- frames

function packFrame({ width, height, t, elev, rugged, temp, precip, coast, river, plates, boundaries, stats }) {
  const n = width * height;
  const elevation = new Int16Array(n);
  const ruggedness = new Uint8Array(n);
  const climate = new Uint8Array(n * 4);
  const precip8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const e = elev[i];
    elevation[i] = clamp(Math.round(e * ELEV_UNITS), -32767, 32767);
    ruggedness[i] = clamp(Math.round(rugged[i] * 255), 0, 255);
    const surface = temp[i] - 6.5 * Math.max(e, 0);
    climate[i * 4] = encodeTemp(temp[i]);
    climate[i * 4 + 1] = clamp(Math.round(moistureIndex(precip[i], surface) * 255), 0, 255);
    // continentality in the range the surface shader's classic "cLow" spans:
    // ~0.3 mid-ocean, 0.46 at the shore, 0.72 deep inland
    const c = coast[i];
    climate[i * 4 + 2] = Math.round(255 * (c > 0 ? 0.47 + 0.25 * Math.min(1, c / 1200) : 0.45 - 0.15 * Math.min(1, -c / 800)));
    climate[i * 4 + 3] = river ? clamp(Math.round(river[i] * 255), 0, 255) : 0;
    precip8[i] = encodePrecip(precip[i]);
  }
  return { width, height, t, elevation, ruggedness, climate, precip: precip8, plates, boundaries, stats };
}

function worldStats(grid, elev, climate, tect) {
  const { area, count: M } = grid;
  let land = 0, total = 0, peak = -Infinity, deep = Infinity, tSum = 0, ice = 0, pLand = 0;
  for (let c = 0; c < M; c++) {
    const a = area[c], e = elev[c];
    total += a;
    tSum += (climate.temp[c] - 6.5 * Math.max(e, 0)) * a;
    if (e > 0) { land += a; pLand += climate.precip[c] * a; }
    if (climate.temp[c] - 6.5 * Math.max(e, 0) < (e > 0 ? -11 : -4)) ice += a;
    if (e > peak) peak = e;
    if (e < deep) deep = e;
  }
  return {
    land: land / total, ice: ice / total, peak, deep,
    meanTemp: tSum / total, landRain: land > 0 ? pLand / land : 0,
    plates: tect.plates.length,
  };
}

// a keyframe of the timeline: the coarse world as latitude / longitude maps
function captureFrame(tect, climate, settings) {
  const grid = tect.grid;
  const width = grid.n * 4, height = grid.n * 2;
  const M = grid.count;
  climate.compute(tect.elev, settings);
  const rugged = new Float32Array(M);
  for (let c = 0; c < M; c++) {
    const e = tect.elev[c];
    rugged[c] = e > 0 ? clamp(tect.orog[c] * 0.75 + Math.max(0, e - 1.0) / 3.2, 0, 1) : tect.orog[c] * 0.25;
  }
  const m = new Float32Array(M), L = new Float32Array(M), S = new Float32Array(M);
  splitLandSea(tect.elev, m, L, S);
  const elev = grid.toLatLong(m, width, height);
  const land = grid.toLatLong(L, width, height), sea = grid.toLatLong(S, width, height);
  for (let i = 0; i < elev.length; i++) elev[i] = landSea(elev[i], land[i], sea[i]);
  return packFrame({
    width, height, t: tect.time,
    elev,
    rugged: grid.toLatLong(rugged, width, height),
    temp: grid.toLatLong(climate.temp, width, height),
    precip: grid.toLatLong(climate.precip, width, height),
    coast: grid.toLatLong(climate.coast, width, height),
    river: null,
    plates: grid.toLatLongNearest(tect.plateId, width, height),
    boundaries: grid.toLatLongNearest(tect.boundaries(), width, height),
    stats: worldStats(grid, tect.elev, climate, tect),
  });
}

// Relief across a coast, from separately interpolated parts: m = share of
// land around, L / S = the land's and the sea's elevations weighted by their
// share. Averaging raw elevations instead would drown the coastal land (a
// 200 m plain next to a 5 km deep ocean floor averages to deep water) and
// shrink every continent by half a cell.
function landSea(m, L, S) {
  if (m > 0.5) return (L / m) * Math.min(1, (m - 0.5) * 3.2);
  return (S / (1 - m)) * Math.min(1, (0.5 - m) * 2.4);
}

function splitLandSea(elev, m, L, S) {
  for (let c = 0; c < elev.length; c++) {
    const e = elev[c];
    if (e > 0) { m[c] = 1; L[c] = e; S[c] = 0; } else { m[c] = 0; L[c] = 0; S[c] = e; }
  }
}

const smooth01 = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------- the run

/**
 * Run a simulation. Yields
 *   { type: 'progress', phase, progress (0..1), t (Myr) }
 *   { type: 'frame', frame }                       a timeline keyframe
 *   { type: 'done', bake, encoded, events }        the final planet
 * `options.encode: false` skips the compressed copy.
 */
export function* runSimulation(input, options = {}) {
  const settings = normalizeSimSettings(input);
  const quality = SIM_QUALITY[settings.quality];
  const rng = createRng(settings.seed ^ 0x51ed270b);
  const noise = createNoise(settings.seed);
  const grid = getSimGrid(quality.tect);

  // ---- 1. plates ----------------------------------------------------------
  yield { type: 'progress', phase: 'tectonics', progress: 0, t: 0 };
  const tect = new Tectonics(grid, { rng, noise, plates: settings.plates, land: settings.land, plateSpeed: settings.plateSpeed, erosion: settings.erosion });
  const climate = new Climate(grid);
  const steps = Math.max(1, Math.ceil(settings.duration / tect.dt));
  tect.dt = settings.duration / steps;
  const frameEvery = Math.max(1, Math.round(steps / quality.frames));
  const TECT_SHARE = 0.62;
  yield { type: 'frame', frame: captureFrame(tect, climate, settings) };
  for (let i = 1; i <= steps; i++) {
    tect.step();
    if (i % frameEvery === 0 || i === steps) yield { type: 'frame', frame: captureFrame(tect, climate, settings) };
    yield { type: 'progress', phase: 'tectonics', progress: TECT_SHARE * i / steps, t: tect.time };
  }

  // ---- 2. relief at full resolution -----------------------------------------
  yield { type: 'progress', phase: 'relief', progress: TECT_SHARE, t: tect.time };
  const fine = getSimGrid(quality.fine);
  const F = fine.count;
  const elev = new Float32Array(F), orog = new Float32Array(F), age = new Float32Array(F);
  const cm = new Float32Array(grid.count), cL = new Float32Array(grid.count), cS = new Float32Array(grid.count);
  splitLandSea(tect.elev, cm, cL, cS);
  const fm = new Float32Array(F), fL = new Float32Array(F), fS = new Float32Array(F);
  const ratio = quality.fine / quality.tect;
  const ca = grid.cellAngle;
  const w1 = 1 / (6 * ca), w2 = 1 / (2.2 * ca);   // warp wavelengths: ~6 and ~2 coarse cells
  const o = new Float64Array(8);
  const sx = rng.range(0, 50), sy = rng.range(0, 50), sz = rng.range(0, 50);
  for (let c = 0; c < F; c++) {
    let x = fine.dirs[c * 3], y = fine.dirs[c * 3 + 1], z = fine.dirs[c * 3 + 2];
    // read the coarse crust through a warped lookup: coasts and ranges get
    // the wandering outlines the plate grid is too coarse for
    const ax = ca * (1.1 * noise(x * w1 + sx, y * w1, z * w1) + 0.38 * noise(x * w2, y * w2 + sy, z * w2));
    const ay = ca * (1.1 * noise(x * w1, y * w1 + sy + 9, z * w1) + 0.38 * noise(x * w2 + sz, y * w2, z * w2));
    const az = ca * (1.1 * noise(x * w1, y * w1, z * w1 + sz + 5) + 0.38 * noise(x * w2, y * w2, z * w2 + sx));
    x += ax; y += ay; z += az;
    grid.bilinear(x, y, z, o);
    fm[c] = cm[o[0]] * o[4] + cm[o[1]] * o[5] + cm[o[2]] * o[6] + cm[o[3]] * o[7];
    fL[c] = cL[o[0]] * o[4] + cL[o[1]] * o[5] + cL[o[2]] * o[6] + cL[o[3]] * o[7];
    fS[c] = cS[o[0]] * o[4] + cS[o[1]] * o[5] + cS[o[2]] * o[6] + cS[o[3]] * o[7];
    orog[c] = tect.orog[o[0]] * o[4] + tect.orog[o[1]] * o[5] + tect.orog[o[2]] * o[6] + tect.orog[o[3]] * o[7];
    age[c] = tect.age[o[0]] * o[4] + tect.age[o[1]] * o[5] + tect.age[o[2]] * o[6] + tect.age[o[3]] * o[7];
    if (c % 200000 === 0) yield { type: 'progress', phase: 'relief', progress: TECT_SHARE + 0.05 * c / F, t: tect.time };
  }
  const scratch = new Float32Array(F);
  for (let i = 0; i < Math.max(1, Math.round(ratio / 2)); i++) {
    for (const field of [fm, fL, fS, orog]) fine.blur(field, 0.7, scratch);
  }
  for (let c = 0; c < F; c++) elev[c] = landSea(fm[c], fL[c], fS[c]);

  // fractal relief below the plate grid's resolution
  const f1 = 1 / (2.5 * ca);
  const octaves = 1 + Math.floor(Math.log2(Math.max(1, 1.25 * ratio)));
  for (let c = 0; c < F; c++) {
    const x = fine.dirs[c * 3], y = fine.dirs[c * 3 + 1], z = fine.dirs[c * 3 + 2];
    const e = elev[c];
    const f = noise.fbm(x * f1 + sz, y * f1 + sx, z * f1 + sy, octaves);
    const r = noise.ridged(x * f1 * 0.8 + sy, y * f1 * 0.8 + sz, z * f1 * 0.8 + sx, octaves);
    if (e > -0.2) {
      const mountain = clamp(orog[c] * 0.9 + Math.max(0, e - 0.7) / 3, 0, 1);
      const hills = 0.05 + 0.22 * smooth01(0, 0.7, e);
      elev[c] = e + hills * f + mountain * (r - 0.42) * (0.5 + 0.38 * Math.max(e, 0));
    } else {
      // ocean floor: rough young ridges, low abyssal hills
      const young = Math.exp(-age[c] / 22);
      elev[c] = e + 0.1 * f + young * 0.55 * (r - 0.5);
    }
    if (c % 200000 === 0) yield { type: 'progress', phase: 'relief', progress: TECT_SHARE + 0.05 + 0.05 * c / F, t: tect.time };
  }

  // ---- 3. climate (on a grid half as fine: it is smooth) ------------------------
  yield { type: 'progress', phase: 'climate', progress: TECT_SHARE + 0.1, t: tect.time };
  const mid = getSimGrid(quality.fine / 2);
  const m = mid.n, fn = fine.n;
  const midElev = new Float32Array(mid.count);
  const toMid = (c) => {
    const face = (c / (fn * fn)) | 0, rem = c - face * fn * fn, j = (rem / fn) | 0, i = rem - j * fn;
    return face * m * m + (j >> 1) * m + (i >> 1);
  };
  for (let c = 0; c < F; c++) midElev[toMid(c)] += elev[c] * 0.25;
  const midClimate = new Climate(mid);
  midClimate.compute(midElev, settings);

  // ---- 4. rivers ------------------------------------------------------------------
  const eroder = new Eroder(fine);
  const rain = new Float32Array(F);
  for (let c = 0; c < F; c++) rain[c] = Math.max(0.03, midClimate.precip[toMid(c)] / 1000);
  const target = Float32Array.from(elev);
  const rounds = settings.erosion > 0 ? 14 : 0;
  for (let i = 0; i < rounds; i++) {
    yield { type: 'progress', phase: 'erosion', progress: TECT_SHARE + 0.14 + 0.16 * i / rounds, t: tect.time };
    eroder.route(elev, rain);
    eroder.erode(elev, { strength: 0.075 * settings.erosion, silt: 0.6, creep: 0.035 });
    if (i < rounds - 1) {
      // the crust keeps rising where rivers cut it down: ridges and peaks
      // stay near their tectonic height, the valleys stay cut
      for (let c = 0; c < F; c++) if (target[c] > 0 && elev[c] < target[c]) elev[c] += (target[c] - elev[c]) * 0.45;
    }
  }
  eroder.route(elev, rain);

  // ---- 5. maps ------------------------------------------------------------------
  yield { type: 'progress', phase: 'bake', progress: TECT_SHARE + 0.31, t: tect.time };
  const rugged = new Float32Array(F), river = new Float32Array(F);
  const nbr = fine.nbr;
  for (let c = 0; c < F; c++) {
    let lo = elev[c], hi = elev[c];
    for (let k = 0; k < 8; k++) {
      const t = nbr[c * 8 + k];
      if (t < 0) continue;
      if (elev[t] < lo) lo = elev[t];
      if (elev[t] > hi) hi = elev[t];
    }
    const local = clamp((hi - Math.max(lo, 0)) / 1.1, 0, 1);
    rugged[c] = elev[c] > 0 ? Math.max(local, orog[c] * 0.5) : orog[c] * 0.2;
    river[c] = elev[c] > 0 ? eroder.riverStrength(c) : 0;
  }
  fine.blur(rugged, 0.8, scratch);
  fine.blur(rugged, 0.8, scratch);

  const width = quality.fine * 4, height = quality.fine * 2;
  const n = width * height;
  const out = {
    elev: new Float32Array(n), rugged: new Float32Array(n), river: new Float32Array(n),
    temp: new Float32Array(n), precip: new Float32Array(n), coast: new Float32Array(n),
    plates: new Uint8Array(n), boundaries: new Uint8Array(n),
  };
  const bounds = tect.boundaries();
  for (let y = 0; y < height; y++) {
    const lat = ((y + 0.5) / height - 0.5) * Math.PI;
    const cl = Math.cos(lat), sl = Math.sin(lat);
    for (let x = 0; x < width; x++) {
      const lon = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      const dx = cl * Math.cos(lon), dz = cl * Math.sin(lon);
      const i = y * width + x;
      fine.bilinear(dx, sl, dz, o);
      out.elev[i] = elev[o[0]] * o[4] + elev[o[1]] * o[5] + elev[o[2]] * o[6] + elev[o[3]] * o[7];
      out.rugged[i] = rugged[o[0]] * o[4] + rugged[o[1]] * o[5] + rugged[o[2]] * o[6] + rugged[o[3]] * o[7];
      // (the strongest of the four: a bilinear tap thins rivers into dotted lines)
      out.river[i] = out.elev[i] > 0 ? Math.max(river[o[0]] * Math.min(1, o[4] * 2.2), river[o[1]] * Math.min(1, o[5] * 2.2), river[o[2]] * Math.min(1, o[6] * 2.2), river[o[3]] * Math.min(1, o[7] * 2.2)) : 0;
      mid.bilinear(dx, sl, dz, o);
      out.temp[i] = midClimate.temp[o[0]] * o[4] + midClimate.temp[o[1]] * o[5] + midClimate.temp[o[2]] * o[6] + midClimate.temp[o[3]] * o[7];
      out.precip[i] = midClimate.precip[o[0]] * o[4] + midClimate.precip[o[1]] * o[5] + midClimate.precip[o[2]] * o[6] + midClimate.precip[o[3]] * o[7];
      out.coast[i] = midClimate.coast[o[0]] * o[4] + midClimate.coast[o[1]] * o[5] + midClimate.coast[o[2]] * o[6] + midClimate.coast[o[3]] * o[7];
      const cell = grid.cellOf(dx, sl, dz);
      out.plates[i] = tect.plateId[cell];
      out.boundaries[i] = bounds[cell];
    }
    if (y % 64 === 0) yield { type: 'progress', phase: 'bake', progress: TECT_SHARE + 0.31 + 0.05 * y / height, t: tect.time };
  }
  const bake = packFrame({
    width, height, t: tect.time, ...out,
    stats: { ...worldStats(mid, midElev, midClimate, tect), peak: out.elev.reduce((a, b) => (b > a ? b : a), -Infinity) },
  });
  bake.rivers = traceRivers(fine, eroder, elev);
  bake.key = simulationKey(settings);
  bake.settings = settings;
  bake.events = tect.events;
  yield { type: 'progress', phase: 'bake', progress: 0.98, t: tect.time };
  const encoded = options.encode === false ? null : encodeSimBake(bake);
  yield { type: 'progress', phase: 'bake', progress: 1, t: tect.time };
  yield { type: 'done', bake, encoded, events: tect.events };
}

/**
 * Run a simulation on the calling thread without blocking it: the work is
 * done in slices of `sliceMs`. Resolves with { bake, encoded, events }, or
 * null when `signal` aborts it.
 *   onProgress({ phase, progress, t })   onFrame(frame)
 */
export async function simulatePlanet(settings, { onProgress, onFrame, signal, sliceMs = 24, encode = true } = {}) {
  const run = runSimulation(settings, { encode });
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let slice = now();
  for (const event of run) {
    if (signal?.aborted) return null;
    if (event.type === 'progress') onProgress?.(event);
    else if (event.type === 'frame') onFrame?.(event.frame);
    else if (event.type === 'done') return { bake: event.bake, encoded: event.encoded, events: event.events };
    if (now() - slice > sliceMs) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      slice = now();
    }
  }
  return null;
}
