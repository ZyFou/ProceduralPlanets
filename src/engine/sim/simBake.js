import { zlibSync, unzlibSync } from 'fflate';
import { classifyBiome } from './Climate.js';
import { RIVER_STRIDE, rasterizeRivers } from './Rivers.js';

// ============================================================================
// Simulation maps: what a simulated planet is drawn from. One "frame" is a
// set of latitude / longitude maps (row 0 = south pole, column 0 = longitude
// -180): the keyframes of the timeline are small ones, the final bake a
// large one. The bake is stored compressed (encodeSimBake) so a validated
// planet loads without running the simulation again.
//
//   elevation   Int16, km * ELEV_UNITS, sea level 0
//   ruggedness  Uint8, how mountainous the ground is (scales the sub-texel relief)
//   climate     Uint8 RGBA: sea-level temperature, moisture index,
//               continentality, river strength
//   precip      Uint8, sqrt-coded precipitation
//   plates      Uint8 plate id, boundaries: 0 none / 1 convergent / 2 divergent / 3 transform
//   rivers      Float32, the river network as curves (see Rivers.js); bakes only
// ============================================================================

export const SIM_BAKE_VERSION = 2;
const RIVER_BYTES = RIVER_STRIDE * 4;
export const ELEV_UNITS = 2000;            // elevation steps per km
/** Height fraction of the simulation's sea level, and the km one unit of height spans. */
export const SIM_SEA_LEVEL = 0.4;
export const SIM_KM_RANGE = 15;
const MAGIC = 'PPSIM1\n';

export const encodeTemp = (c) => Math.max(0, Math.min(255, Math.round((c + 40) / 80 * 255)));
export const decodeTemp = (v) => v / 255 * 80 - 40;
export const encodePrecip = (mm) => Math.max(0, Math.min(255, Math.round(Math.sqrt(Math.max(mm, 0)) * 4)));
export const decodePrecip = (v) => (v / 4) ** 2;
export const elevationKm = (v) => v / ELEV_UNITS;
/**
 * The shore is drawn steeper than it is: the first metres above and below
 * the sea rise and fall quickly (km added on each side). At the planet's
 * exaggerated relief a true coastal plain is a film of water on one side
 * and of sand on the other, which the surface shading (beaches, surf,
 * shallows) would stretch over whole provinces.
 */
export const SIM_SHORE_RISE = 0.3;
const SHORE_DROP = 0.55, SEA_KM = 9;
/** Elevation (km) -> the terrain's height fraction. */
export function heightFraction(km) {
  if (km > 0) return Math.min(1, SIM_SEA_LEVEL + (km + SIM_SHORE_RISE * (1 - Math.exp(-km / 0.05))) / SIM_KM_RANGE);
  const depth = -km + SHORE_DROP * (1 - Math.exp(km / 0.06));
  return SIM_SEA_LEVEL * (1 - 0.98 * Math.min(1, depth / SEA_KM));
}

/** Biome id per texel of a frame (see BIOMES), computed on demand. */
export function frameBiomes(frame) {
  if (frame.biomes) return frame.biomes;
  const n = frame.width * frame.height;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = classifyBiome(frame.elevation[i] / ELEV_UNITS, decodeTemp(frame.climate[i * 4]), decodePrecip(frame.precip[i]));
  }
  frame.biomes = out;
  return out;
}

// row-wise deltas: smooth maps turn into long runs of small numbers
function delta8(src, width, stride = 1, offset = 0) {
  const n = src.length / stride;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = src[i * stride + offset];
    out[i] = i % width === 0 ? v : (v - src[(i - 1) * stride + offset]) & 255;
  }
  return out;
}
function undelta8(src, width, dst, stride = 1, offset = 0) {
  let prev = 0;
  for (let i = 0; i < src.length; i++) {
    prev = i % width === 0 ? src[i] : (prev + src[i]) & 255;
    dst[i * stride + offset] = prev;
  }
}

/** Compress a bake (the final frame + its metadata) into one Uint8Array. */
export function encodeSimBake(bake) {
  const { width, height } = bake;
  const n = width * height;
  const rivers = bake.rivers ?? new Float32Array(0);
  const reaches = Math.floor(rivers.length / RIVER_STRIDE);
  const header = {
    version: SIM_BAKE_VERSION, width, height, rivers: reaches, key: bake.key ?? null,
    settings: bake.settings ?? null, stats: bake.stats ?? null, events: bake.events ?? [], t: bake.t ?? 0,
  };
  const payload = new Uint8Array(n * 10 + reaches * RIVER_BYTES);
  // elevation: deltas, low and high bytes in separate planes
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const v = bake.elevation[i];
    const d = (i % width === 0 ? v : v - prev) & 0xffff;
    prev = v;
    payload[i] = d & 255;
    payload[n + i] = d >> 8;
  }
  payload.set(delta8(bake.ruggedness, width), n * 2);
  for (let ch = 0; ch < 4; ch++) payload.set(delta8(bake.climate, width, 4, ch), n * (3 + ch));
  payload.set(delta8(bake.precip, width), n * 7);
  payload.set(delta8(bake.plates, width), n * 8);
  payload.set(bake.boundaries, n * 9);
  // rivers: their floats as they are (little-endian)
  const riverView = new DataView(payload.buffer, n * 10);
  for (let i = 0; i < reaches * RIVER_STRIDE; i++) riverView.setFloat32(i * 4, rivers[i], true);
  const packed = zlibSync(payload, { level: 6 });
  const head = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(MAGIC.length + 4 + head.length + packed.length);
  for (let i = 0; i < MAGIC.length; i++) out[i] = MAGIC.charCodeAt(i);
  new DataView(out.buffer).setUint32(MAGIC.length, head.length, true);
  out.set(head, MAGIC.length + 4);
  out.set(packed, MAGIC.length + 4 + head.length);
  return out;
}

/** Inverse of encodeSimBake. Throws on anything that is not a bake. */
export function decodeSimBake(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC.charCodeAt(i)) throw new Error('Not a planet simulation bake.');
  }
  const headLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(MAGIC.length, true);
  const start = MAGIC.length + 4;
  if (headLength > 1 << 20 || start + headLength > bytes.length) throw new Error('Malformed planet simulation bake.');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + headLength)));
  const { width, height } = header;
  // (version 1: the same maps, without the river network)
  if (header.version !== 1 && header.version !== SIM_BAKE_VERSION) throw new Error(`Unsupported simulation bake version ${header.version}.`);
  const reaches = header.version >= 2 ? header.rivers : 0;
  if (!Number.isInteger(reaches) || reaches < 0 || reaches > 1 << 22) throw new Error('Malformed planet simulation bake.');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 4 || width > 8192 || height > 4096) {
    throw new Error('Malformed planet simulation bake.');
  }
  const n = width * height;
  // fixed output size: a corrupt stream cannot allocate without bound
  const size = n * 10 + reaches * RIVER_BYTES;
  const payload = unzlibSync(bytes.subarray(start + headLength), { out: new Uint8Array(size) });
  if (payload.length !== size) throw new Error('Truncated planet simulation bake.');
  const elevation = new Int16Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const d = payload[i] | (payload[n + i] << 8);
    prev = i % width === 0 ? (d << 16) >> 16 : ((prev + d) << 16) >> 16;
    elevation[i] = prev;
  }
  const ruggedness = new Uint8Array(n);
  undelta8(payload.subarray(n * 2, n * 3), width, ruggedness);
  const climate = new Uint8Array(n * 4);
  for (let ch = 0; ch < 4; ch++) undelta8(payload.subarray(n * (3 + ch), n * (4 + ch)), width, climate, 4, ch);
  const precip = new Uint8Array(n);
  undelta8(payload.subarray(n * 7, n * 8), width, precip);
  const plates = new Uint8Array(n);
  undelta8(payload.subarray(n * 8, n * 9), width, plates);
  const boundaries = payload.slice(n * 9, n * 10);
  const rivers = new Float32Array(reaches * RIVER_STRIDE);
  const riverView = new DataView(payload.buffer, payload.byteOffset + n * 10, reaches * RIVER_BYTES);
  for (let i = 0; i < rivers.length; i++) {
    const v = riverView.getFloat32(i * 4, true);
    rivers[i] = Number.isFinite(v) ? v : 0;
  }
  return {
    width, height, key: header.key, settings: header.settings, stats: header.stats,
    events: header.events ?? [], t: header.t ?? 0,
    elevation, ruggedness, climate, precip, plates, boundaries, rivers,
  };
}

/**
 * The GPU maps of a frame: `heightData` (Float32 RGBA: height fraction,
 * ruggedness, then the texel's list of river reaches: start and count),
 * `climateData` (the frame's own RGBA bytes) and `rivers` (the lists of the
 * river map, see rasterizeRivers; null when the frame has no river).
 */
export function frameTextures(frame) {
  const n = frame.width * frame.height;
  const height = new Float32Array(n * 4);
  const { elevation, ruggedness } = frame;
  for (let i = 0; i < n; i++) {
    height[i * 4] = heightFraction(elevation[i] / ELEV_UNITS);
    height[i * 4 + 1] = ruggedness[i] / 255;
  }
  const rivers = frame.rivers?.length ? rasterizeRivers(frame.rivers, frame.width, frame.height, height) : null;
  return { width: frame.width, height: frame.height, heightData: height, climateData: frame.climate, rivers };
}
