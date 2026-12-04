import * as THREE from 'three';
import { NOISE_FUNCTIONS_GLSL } from '../noiseGLSL.js';
import { cpuRidgedMF } from '../PlanetHeightSampler.js';
import { frameTextures, decodeSimBake, SIM_SEA_LEVEL, SIM_SHORE_RISE, SIM_KM_RANGE } from './simBake.js';

// ============================================================================
// Terrain program of a simulated planet: the height field reads the
// simulation's maps instead of evaluating noise.
//
//   uSimHeight   latitude / longitude float map (r: height fraction,
//                g: ruggedness), sampled with a bicubic B-spline (smooth to
//                the second derivative, so the analytic normals have no
//                texel facets)
//   uSimClimate  rgba8: sea-level temperature, moisture index,
//                continentality, river strength (see simBake.js)
//
// A map texel spans tens of kilometres: below that the relief is a ridged
// fractal whose strength follows the map's ruggedness (crumpled ranges,
// quiet plains), so the planet holds up from orbit down to the ground.
//
// A program has the shape the engine expects from GraphCompiler: { glsl,
// uniforms, evaluate, signature, structureSignature }. One GLSL for every
// simulated planet: swapping maps (timeline keyframes, a new bake) never
// recompiles a shader.
// ============================================================================

const TAU = Math.PI * 2;
/** Mean of the ridged fractal (the sub-texel relief is centred on it). */
const RIDGE_MEAN = 0.76;
/** Map texels per feature of the first sub-texel octave. */
const DETAIL_TEXELS = 1.5;

const SIM_GLSL = /* glsl */ `
#define PP_SIM_TERRAIN
// height the shore is drawn above its true elevation (see simBake.js), as a height fraction
const float SIM_SHORE_RISE = ${(SIM_SHORE_RISE / SIM_KM_RANGE).toFixed(5)};
uniform highp sampler2D uSimHeight;
uniform sampler2D uSimClimate;
uniform vec2 uSimSize;      // map size (texels)
uniform float uSimDetail;   // strength of the relief below the map's resolution
uniform float uSimFreq;     // its base frequency (noise units per unit of direction)

vec2 simUV(vec3 dir) {
  return vec2(atan(dir.z, dir.x) / 6.28318531 + 0.5, asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265 + 0.5);
}

/** The simulation's climate at dir: sea-level temperature, moisture, continentality, river. */
vec4 simClimate(vec3 dir) {
  return texture(uSimClimate, simUV(dir));
}

// a texel of the height map: wraps around in longitude, continues over the poles
vec2 simTexel(ivec2 p) {
  int W = int(uSimSize.x), H = int(uSimSize.y);
  if (p.y < 0) { p.y = -1 - p.y; p.x += W / 2; }
  else if (p.y >= H) { p.y = 2 * H - 1 - p.y; p.x += W / 2; }
  p.x = (p.x + W) % W;
  return texelFetch(uSimHeight, p, 0).rg;
}

// cubic B-spline weights (w) and their derivatives (d) at f in [0, 1)
void simSpline(float f, out vec4 w, out vec4 d) {
  float g = 1.0 - f, f2 = f * f, f3 = f2 * f;
  w = vec4(g * g * g, 3.0 * f3 - 6.0 * f2 + 4.0, -3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0, f3) / 6.0;
  d = vec4(-0.5 * g * g, 1.5 * f2 - 2.0 * f, -1.5 * f2 + f + 0.5, 0.5 * f2);
}

// the maps at st (texels): v = (height, ruggedness), du / dv = their slopes per texel
void simSample(vec2 st, out vec2 v, out vec2 du, out vec2 dv) {
  vec2 base = floor(st);
  ivec2 i = ivec2(base) - 1;
  vec4 wx, dx, wy, dy;
  simSpline(st.x - base.x, wx, dx);
  simSpline(st.y - base.y, wy, dy);
  v = vec2(0.0); du = vec2(0.0); dv = vec2(0.0);
  for (int y = 0; y < DYN(4); y++) {
    vec2 row = vec2(0.0), rowD = vec2(0.0);
    for (int x = 0; x < 4; x++) {
      vec2 t = simTexel(i + ivec2(x, y));
      row += t * wx[x];
      rowD += t * dx[x];
    }
    v += row * wy[y];
    du += rowD * wy[y];
    dv += row * dy[y];
  }
}

// ridgedMF (noiseGLSL.js) for the sub-texel relief: the same fractal, with
// its octaves faded against this layer's own frequency in the vertex shader
vec4 simRidged(vec3 p) {
  float sum = 0.0;
  vec3 grad = vec3(0.0);
  float amp = 0.5, norm = 0.0;
  float w = 1.0;
  vec3 dw = vec3(0.0);
  float lac = 1.0;
  vec3 q = p;
  for (int i = 0; i < DYN(OCTAVES); i++) {
#ifdef OCT_LOD
    float f = octFade(uSimFreq * lac / uRadius);
    vec4 n = vec4(0.0);
    if (f > 0.0) n = gnoised(q);
    n.yzw *= f;
#else
    vec4 n = gnoised(q);
#endif
    vec3 gn = lac * n.yzw;
    float an = sqrt(n.x * n.x + RIDGE_ROUND * RIDGE_ROUND);
    float r = 1.0 - (an - RIDGE_ROUND);
    float kr = float(i < RIDGED_OCT);
    float s = mix(FBM_MEAN + n.x * FBM_SPREAD, r * r, kr);
    vec3 ds = gn * mix(FBM_SPREAD, -2.0 * r * (n.x / an), kr);
#ifdef OCT_LOD
    s = mix(i < RIDGED_OCT ? RIDGE_AVG : FBM_MEAN, s, f);
#endif
    float sw = s * w;
    vec3 dsw = ds * w + s * dw;
    sum += amp * sw;
    grad = OCT_ROT * grad + amp * dsw;
    norm += amp;
    float wr = clamp(sw * 2.0, 0.0, 1.0);
    w = wr * (2.0 - wr);
    dw = (wr > 0.0 && wr < 1.0) ? OCT_ROT * (dsw * (4.0 - 4.0 * wr)) : vec3(0.0);
    amp *= uPersistence;
    lac *= uLacunarity;
    q = OCT_ROT * q * uLacunarity;
  }
  return vec4(sum, octaveFrameToDomain() * grad) / max(norm, 1e-5);
}

float heightField(vec3 dir, out vec3 grad, out float cLow, out float mtn) {
  float cosLat = max(length(dir.xz), 0.01);
  vec2 uv = simUV(dir);
  vec2 v, du, dv;
  simSample(uv * uSimSize - 0.5, v, du, dv);
  // slopes per texel -> gradients on the sphere (per unit of direction)
  vec3 east = vec3(-dir.z, 0.0, dir.x) / cosLat;
  vec3 north = cross(east, dir);
  float ku = uSimSize.x / (6.28318531 * cosLat), kv = uSimSize.y / 3.14159265;
  vec3 gH = east * (du.x * ku) + north * (dv.x * kv);
  vec3 gR = east * (du.y * ku) + north * (dv.y * kv);

  float h = v.x;
  float rug = clamp(v.y, 0.0, 1.0);
  // relief below the map's resolution: rugged where the crust was folded,
  // faint on the plains and under the sea
  vec2 land = smoothstepD(${(SIM_SEA_LEVEL - 0.012).toFixed(3)}, ${(SIM_SEA_LEVEL + 0.004).toFixed(3)}, h);
  float wet = mix(0.25, 1.0, land.x);
  float rough = 0.008 + 0.3 * rug * rug;
  float amp = uSimDetail * rough * wet;
  vec3 dAmp = uSimDetail * (0.6 * rug * wet * gR + rough * 0.75 * land.y * gH);
  vec4 R = simRidged(dir * uSimFreq + uSeedOffset);
  float d = R.x - ${RIDGE_MEAN.toFixed(3)};
  h += amp * d;
  grad = gH + dAmp * d + amp * uSimFreq * R.yzw;

  cLow = simClimate(dir).b;
  mtn = land.x * smoothstep(0.3, 0.85, rug + 0.3 * d);
  if (h <= 0.0 || h >= 1.0) grad = vec3(0.0);
  return clamp(h, 0.0, 1.0);
}

float heightOnly(vec3 dir) { vec3 g; float cl, mt; return heightField(dir, g, cl, mt); }
`;

// the classic library stays (noise helpers, the surface shading uses them);
// its own height field steps aside for the simulated one
const CLASSIC = NOISE_FUNCTIONS_GLSL
  .replace(/\bheightField\b/g, 'ppClassicHeightField')
  .replace('return ppClassicHeightField(dir, g, cl, mt);', 'return heightField(dir, g, cl, mt);');
const GLSL = `float heightField(vec3 dir, out vec3 grad, out float cLow, out float mtn);\n${CLASSIC}\n${SIM_GLSL}`;

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** An ocean world: what a simulated planet shows before its simulation has run. */
function emptyFrame() {
  const width = 8, height = 4, n = width * height;
  const climate = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / width);
    const lat = ((row + 0.5) / height - 0.5) * Math.PI;
    climate[i * 4] = Math.round((28 - 50 * Math.abs(Math.sin(lat)) ** 3.6 + 40) / 80 * 255);
    climate[i * 4 + 1] = 128;
    climate[i * 4 + 2] = 77;
  }
  return { width, height, elevation: new Int16Array(n).fill(-7000), ruggedness: new Uint8Array(n), climate };
}

/**
 * The GPU maps of a simulated planet (and their CPU copy for the height
 * sampler). setFrame() swaps them in place: materials that hold the uniforms
 * follow without being rebuilt.
 */
export class SimulationMaps {
  constructor() {
    this.uniforms = {
      uSimHeight: { value: null },
      uSimClimate: { value: null },
      uSimSize: { value: new THREE.Vector2(8, 4) },
      uSimDetail: { value: 1 },
      uSimFreq: { value: 1 },
    };
    /** Bumped at every change of the maps. */
    this.revision = 0;
    /** The frame / bake the maps were built from (null: the placeholder ocean). */
    this.source = null;
    this.width = 0;
    this.height = 0;
    this._height = null;
    this._climate = null;
    this.setFrame(null);
  }

  /** frame: a simulation keyframe or bake ({ width, height, elevation, ruggedness, climate }), or null. */
  setFrame(frame) {
    const maps = frameTextures(frame ?? emptyFrame());
    const { width, height } = maps;
    const u = this.uniforms;
    if (width !== this.width || height !== this.height) {
      u.uSimHeight.value?.dispose();
      u.uSimClimate.value?.dispose();
      const h = new THREE.DataTexture(new Float32Array(maps.heightData), width, height, THREE.RGFormat, THREE.FloatType);
      h.minFilter = h.magFilter = THREE.NearestFilter;
      h.generateMipmaps = false;
      const c = new THREE.DataTexture(new Uint8Array(maps.climateData), width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
      c.minFilter = c.magFilter = THREE.LinearFilter;
      c.wrapS = THREE.RepeatWrapping;
      c.wrapT = THREE.ClampToEdgeWrapping;
      c.generateMipmaps = false;
      u.uSimHeight.value = h;
      u.uSimClimate.value = c;
      this.width = width;
      this.height = height;
      u.uSimSize.value.set(width, height);
      u.uSimFreq.value = width / (TAU * DETAIL_TEXELS);
    } else {
      u.uSimHeight.value.image.data.set(maps.heightData);
      u.uSimClimate.value.image.data.set(maps.climateData);
    }
    u.uSimHeight.value.needsUpdate = true;
    u.uSimClimate.value.needsUpdate = true;
    this._height = u.uSimHeight.value.image.data;
    this._climate = u.uSimClimate.value.image.data;
    this.source = frame ?? null;
    this.revision++;
  }

  // CPU mirror of simTexel()
  _texel(x, y, channel) {
    const W = this.width, H = this.height;
    if (y < 0) { y = -1 - y; x += W >> 1; } else if (y >= H) { y = 2 * H - 1 - y; x += W >> 1; }
    x = (x + W) % W;
    return this._height[(y * W + x) * 2 + channel];
  }

  /** CPU mirror of simSample(): [height, ruggedness] at a unit direction. */
  sample(x, y, z, out = [0, 0]) {
    const W = this.width, H = this.height;
    const sx = (Math.atan2(z, x) / TAU + 0.5) * W - 0.5;
    const sy = (Math.asin(clamp(y, -1, 1)) / Math.PI + 0.5) * H - 0.5;
    const bx = Math.floor(sx), by = Math.floor(sy);
    const wx = spline(sx - bx, _wx), wy = spline(sy - by, _wy);
    let h = 0, r = 0;
    for (let j = 0; j < 4; j++) {
      let rowH = 0, rowR = 0;
      for (let i = 0; i < 4; i++) {
        rowH += this._texel(bx - 1 + i, by - 1 + j, 0) * wx[i];
        rowR += this._texel(bx - 1 + i, by - 1 + j, 1) * wx[i];
      }
      h += rowH * wy[j];
      r += rowR * wy[j];
    }
    out[0] = h; out[1] = r;
    return out;
  }

  /** The climate map at a unit direction (nearest texel): [temperature C at sea level, moisture 0..1, continentality, river 0..1]. */
  climateAt(x, y, z, out = [0, 0, 0, 0]) {
    const W = this.width, H = this.height;
    const px = clamp(Math.floor((Math.atan2(z, x) / TAU + 0.5) * W), 0, W - 1);
    const py = clamp(Math.floor((Math.asin(clamp(y, -1, 1)) / Math.PI + 0.5) * H), 0, H - 1);
    const o = (py * W + px) * 4, c = this._climate;
    out[0] = c[o] / 255 * 80 - 40; out[1] = c[o + 1] / 255; out[2] = c[o + 2] / 255; out[3] = c[o + 3] / 255;
    return out;
  }

  dispose() {
    this.uniforms.uSimHeight.value?.dispose();
    this.uniforms.uSimClimate.value?.dispose();
  }
}

const _wx = [0, 0, 0, 0], _wy = [0, 0, 0, 0], _s = [0, 0];
function spline(f, w) {
  const g = 1 - f, f2 = f * f, f3 = f2 * f;
  w[0] = g * g * g / 6;
  w[1] = (3 * f3 - 6 * f2 + 4) / 6;
  w[2] = (-3 * f3 + 3 * f2 + 3 * f + 1) / 6;
  w[3] = f3 / 6;
  return w;
}

/**
 * The terrain program of a simulated planet.
 * @param {SimulationMaps} maps
 * @param {object} params    the planet's live parameters (octaves, persistence, lacunarity)
 * @param {object} uniforms  the planet's shared uniforms (uSeedOffset)
 */
export function createSimTerrainProgram(maps, params, uniforms) {
  return {
    simulated: true,
    glsl: GLSL,
    uniforms: maps.uniforms,
    structureSignature: 'sim1',
    // (the maps change in place: the shore map, the LOD bounds and the trees follow this)
    get signature() { return `sim1|${maps.revision}`; },
    /** CPU mirror of the GLSL heightField (value path). */
    evaluate(dir) {
      const { x, y, z } = dir;
      const s = maps.sample(x, y, z, _s);
      const rug = clamp(s[1], 0, 1);
      const land = smoothstep(SIM_SEA_LEVEL - 0.012, SIM_SEA_LEVEL + 0.004, s[0]);
      const amp = maps.uniforms.uSimDetail.value * (0.008 + 0.3 * rug * rug) * (0.25 + 0.75 * land);
      const f = maps.uniforms.uSimFreq.value, seed = uniforms.uSeedOffset.value;
      const d = cpuRidgedMF(x * f + seed.x, y * f + seed.y, z * f + seed.z, params) - RIDGE_MEAN;
      return {
        height: clamp(s[0] + amp * d, 0, 1),
        gradient: [0, 0, 0],
        cLow: maps.climateAt(x, y, z)[2],
        mtn: land * smoothstep(0.3, 0.85, rug + 0.3 * d),
      };
    },
  };
}

/** A frame, a decoded bake or the bytes of an encoded one -> a frame (null stays null). */
export function toSimulationFrame(data) {
  if (!data) return null;
  if (data instanceof Uint8Array || data instanceof ArrayBuffer) return decodeSimBake(data);
  if (!data.elevation || !data.climate || !data.ruggedness) throw new Error('Not a planet simulation frame.');
  return data;
}
