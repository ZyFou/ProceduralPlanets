import * as THREE from 'three';
import { NOISE_FUNCTIONS_GLSL } from '../noiseGLSL.js';
import { cpuRidgedMF, cpuGnoise } from '../PlanetHeightSampler.js';
import { frameTextures, decodeSimBake, SIM_SEA_LEVEL, SIM_SHORE_RISE, SIM_KM_RANGE } from './simBake.js';
import { RIVER_LIST, RIVER_MAX_WIDTH, RIVER_MEANDER, RIVER_MEANDER_FREQ, riverBank, riverValley, riverLookup } from './Rivers.js';

// ============================================================================
// Terrain program of a simulated planet: the height field reads the
// simulation's maps instead of evaluating noise.
//
//   uSimHeight   latitude / longitude float map (r: height fraction,
//                g: ruggedness), sampled with a bicubic B-spline (smooth to
//                the second derivative, so the analytic normals have no
//                texel facets); b, a: the texel's list of river reaches
//                (start, count)
//   uSimRivers   rgba float: those lists (Rivers.js); the distance to a
//                reach is exact, so rivers are smooth lines, not texels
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
uniform highp sampler2D uSimRivers;
uniform vec2 uSimSize;      // map size (texels)
uniform float uSimDetail;   // strength of the relief below the map's resolution
uniform float uSimFreq;     // its base frequency (noise units per unit of direction)
uniform float uRiverWidth;  // width of the rivers (1 = to the simulation's scale, 0 = none)
// the river at the last heightField() point: x distance to its centre line,
// y its half-width, both in cells (texels of latitude), z its strength,
// w 1 when there is one nearby
vec4 gSimRiver = vec4(1e3, 0.0, 0.0, 0.0);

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

// half-width of a river of strength s, and how far its banks rise beyond
// the water's edge (cells; see riverHalfWidth / riverBank in Rivers.js)
float simRiverHalf(float s) {
  return min(uRiverWidth, ${RIVER_MAX_WIDTH.toFixed(1)}) * (uSimSize.x / 1024.0) * (0.19 * s + 0.035 * smoothstep(0.0, 0.06, s));
}
float simRiverBank(float hw) { return 0.08 * (uSimSize.x / 1024.0) + 0.5 * hw; }
float simRiverValley(float hw) { return 0.25 * (uSimSize.x / 1024.0) + 1.5 * hw; }

// a point of the network (longitude, latitude) on the plane tangent at ll (cells)
vec2 simRiverPoint(vec2 q, vec2 ll, float cosLat) {
  float dx = (q.x - ll.x) / 6.28318531;
  dx -= floor(dx + 0.5);
  return vec2(dx * cosLat, (q.y - ll.y) / 6.28318531) * uSimSize.x;
}

// distance of the origin to the reach a -> c -> b (a quadratic Bezier); t:
// where along it, foot: the nearest point
float simReachDist(vec2 a, vec2 c, vec2 b, out float t, out vec2 foot) {
  vec2 u = 2.0 * (c - a), v = a - 2.0 * c + b;
  // the best of five samples, refined
  float best = 1e9;
  t = 0.0;
  for (int i = 0; i < 5; i++) {
    float s = float(i) * 0.25;
    vec2 q = a + (u + v * s) * s;
    float d = dot(q, q);
    if (d < best) { best = d; t = s; }
  }
  for (int i = 0; i < 3; i++) {
    vec2 q = a + (u + v * t) * t, dq = u + 2.0 * v * t;
    t = clamp(t - dot(q, dq) / max(dot(dq, dq), 1e-9), 0.0, 1.0);
  }
  foot = a + (u + v * t) * t;
  return length(foot);
}

// The nearest river at dir (uv: its map coordinates): the distance beyond
// its bank in cells (negative in the water). gE: the slope of that distance
// (per unit of direction); info: distance to the line, half-width, strength.
// Rivers wander: the network is drawn at the scale of the map's cells, so
// the point is looked up a little aside, by a slow noise (meanders).
float simRiver(vec3 dir, vec2 uv, vec3 east, vec3 north, out vec3 gE, out vec3 info) {
  ivec2 size = ivec2(uSimSize);
  float best = 1e3;
  gE = vec3(0.0);
  info = vec3(1e3, 0.0, 0.0);
  // (no reach within a meander of this texel: most of the land)
  if (texelFetch(uSimHeight, clamp(ivec2(floor(uv * uSimSize)), ivec2(0), size - 1), 0).a == 0.0) return best;
  const float F = ${RIVER_MEANDER_FREQ.toFixed(3)};
  vec4 n1 = gnoised(dir * F + uSeedOffset * 0.31);
  vec4 n2 = gnoised(dir * F - uSeedOffset * 0.47 + 17.3);
  float wander = ${RIVER_MEANDER.toFixed(3)} * uSimSize.x / 1024.0;
  float cosLat = max(cos((uv.y - 0.5) * 3.14159265), 0.04);
  uv += wander * vec2(n1.x / (uSimSize.x * cosLat), n2.x / uSimSize.y);
  uv = vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0));
  vec2 head = texelFetch(uSimHeight, clamp(ivec2(floor(uv * uSimSize)), ivec2(0), size - 1), 0).ba;
  int count = int(max(head.y, 0.0) + 0.5);
  if (count == 0) return best;
  int start = int(head.x + 0.5);
  vec2 ll = vec2((uv.x - 0.5) * 6.28318531, (uv.y - 0.5) * 3.14159265);
  cosLat = cos(ll.y);
  vec2 away = vec2(0.0);
  for (int i = 0; i < DYN(${RIVER_LIST}); i++) {
    if (i >= count) break;
    int o = start + 2 * i;
    vec4 p0 = texelFetch(uSimRivers, ivec2(o % size.x, o / size.x), 0);
    vec4 p1 = texelFetch(uSimRivers, ivec2((o + 1) % size.x, (o + 1) / size.x), 0);
    float t;
    vec2 foot;
    float d = simReachDist(simRiverPoint(p0.xy, ll, cosLat), simRiverPoint(p0.zw, ll, cosLat),
                           simRiverPoint(p1.xy, ll, cosLat), t, foot);
    float s = mix(p1.z, p1.w, t);
    float hw = simRiverHalf(s);
    if (d - hw < best) {
      best = d - hw;
      away = -foot / max(d, 1e-5);
      info = vec3(d, hw, s);
    }
  }
  gE = (east * away.x + north * away.y) * (uSimSize.x / 6.28318531)
     + (n1.yzw * away.x + n2.yzw * away.y) * (wander * F);
  return best;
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
  // rivers run in a bed: level water between two banks, cut a little below
  // the floor of a valley, where the small relief dies down
  gSimRiver = vec4(1e3, 0.0, 0.0, 0.0);
  float bed = 0.0;
  vec3 gBed = vec3(0.0);
  if (uRiverWidth > 0.0 && land.x > 0.0) {
    vec3 gE, info;
    float e = simRiver(dir, uv, east, north, gE, info);
    if (e < simRiverValley(info.y)) {
      vec2 kv = smoothstepD(0.0, simRiverValley(info.y), e);
      dAmp = dAmp * kv.x + amp * kv.y * gE;
      amp *= kv.x;
      float bank = simRiverBank(info.y);
      if (e < bank) {
        vec2 k = smoothstepD(0.0, bank, e);
        float depth = (0.0003 + 0.008 * info.y * 1024.0 / uSimSize.x) * land.x;
        bed = depth * (1.0 - k.x);
        gBed = -depth * k.y * gE;
      }
      gSimRiver = vec4(info, 1.0);
    }
  }
  vec4 R = simRidged(dir * uSimFreq + uSeedOffset);
  float d = R.x - ${RIDGE_MEAN.toFixed(3)};
  h += amp * d - bed;
  grad = gH + dAmp * d + amp * uSimFreq * R.yzw - gBed;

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
  return { width, height, elevation: new Int16Array(n).fill(-7000), ruggedness: new Uint8Array(n), climate, rivers: null };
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
      uSimRivers: { value: null },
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
    this._rivers = null;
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
      const h = new THREE.DataTexture(maps.heightData, width, height, THREE.RGBAFormat, THREE.FloatType);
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
      u.uSimHeight.value.image.data = maps.heightData;
      u.uSimClimate.value.image.data.set(maps.climateData);
    }
    u.uSimHeight.value.needsUpdate = true;
    u.uSimClimate.value.needsUpdate = true;
    this._height = u.uSimHeight.value.image.data;
    this._climate = u.uSimClimate.value.image.data;
    // rivers: a map of their own (1 x 1 when there is none)
    const rivers = maps.rivers;
    const rw = rivers ? rivers.width : 1, rh = rivers ? rivers.height : 1;
    let r = u.uSimRivers.value;
    if (!r || r.image.width !== rw || r.image.height !== rh) {
      r?.dispose();
      r = new THREE.DataTexture(rivers ? rivers.data : new Float32Array(4), rw, rh, THREE.RGBAFormat, THREE.FloatType);
      r.minFilter = r.magFilter = THREE.NearestFilter;
      r.generateMipmaps = false;
      u.uSimRivers.value = r;
    } else {
      r.image.data = rivers ? rivers.data : new Float32Array(4);
    }
    r.needsUpdate = true;
    this._rivers = rivers ? rivers.data : null;
    this.source = frame ?? null;
    this.revision++;
  }

  // CPU mirror of simTexel()
  _texel(x, y, channel) {
    const W = this.width, H = this.height;
    if (y < 0) { y = -1 - y; x += W >> 1; } else if (y >= H) { y = 2 * H - 1 - y; x += W >> 1; }
    x = (x + W) % W;
    return this._height[(y * W + x) * 4 + channel];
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

  /**
   * CPU mirror of simRiver(): the nearest river at a unit direction, for a
   * width scale. out: [distance beyond the bank, distance to the centre
   * line, half-width (cells), strength]; the first is 1e3 when none is near.
   * seed: the planet's seed offset ({ x, y, z }), for the rivers as the
   * planet draws them, meanders included; without it, the network as traced.
   */
  riverAt(x, y, z, widthScale = 1, out = [0, 0, 0, 0], seed = null) {
    out[0] = 1e3; out[1] = 1e3; out[2] = 0; out[3] = 0;
    if (!this._rivers) return out;
    const W = this.width, H = this.height;
    let u = Math.atan2(z, x) / TAU + 0.5, v = Math.asin(clamp(y, -1, 1)) / Math.PI + 0.5;
    if (seed) {
      if (!this._height[(clamp(Math.floor(v * H), 0, H - 1) * W + clamp(Math.floor(u * W), 0, W - 1)) * 4 + 3]) return out;
      const F = RIVER_MEANDER_FREQ, wander = RIVER_MEANDER * W / 1024;
      const n1 = cpuGnoise(x * F + seed.x * 0.31, y * F + seed.y * 0.31, z * F + seed.z * 0.31);
      const n2 = cpuGnoise(x * F - seed.x * 0.47 + 17.3, y * F - seed.y * 0.47 + 17.3, z * F - seed.z * 0.47 + 17.3);
      const cosLat = Math.max(Math.cos((v - 0.5) * Math.PI), 0.04);
      u += wander * n1 / (W * cosLat);
      u -= Math.floor(u);
      v = clamp(v + wander * n2 / H, 0, 1);
    }
    return riverLookup(this._height, this._rivers, W, H, u, v, widthScale, out);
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
    this.uniforms.uSimRivers.value?.dispose();
  }
}

const _wx = [0, 0, 0, 0], _wy = [0, 0, 0, 0], _s = [0, 0], _rv = [0, 0, 0, 0];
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
    // (the maps change in place, the rivers' width cuts their beds: the
    // shore map, the LOD bounds and the trees follow this)
    get signature() { return `sim1|${maps.revision}|${uniforms.uRiverWidth?.value ?? 0}`; },
    /** CPU mirror of the GLSL heightField (value path). */
    evaluate(dir) {
      const { x, y, z } = dir;
      const s = maps.sample(x, y, z, _s);
      const rug = clamp(s[1], 0, 1);
      const land = smoothstep(SIM_SEA_LEVEL - 0.012, SIM_SEA_LEVEL + 0.004, s[0]);
      let amp = maps.uniforms.uSimDetail.value * (0.008 + 0.3 * rug * rug) * (0.25 + 0.75 * land);
      let bed = 0;
      const riverWidth = uniforms.uRiverWidth?.value ?? 0;
      if (riverWidth > 0 && land > 0) {
        const r = maps.riverAt(x, y, z, riverWidth, _rv, uniforms.uSeedOffset.value);
        const valley = riverValley(r[2], maps.width);
        if (r[0] < valley) {
          amp *= smoothstep(0, valley, r[0]);
          const bank = riverBank(r[2], maps.width);
          if (r[0] < bank) bed = (0.0003 + 0.008 * r[2] * 1024 / maps.width) * land * (1 - smoothstep(0, bank, r[0]));
        }
      }
      const f = maps.uniforms.uSimFreq.value, seed = uniforms.uSeedOffset.value;
      const d = cpuRidgedMF(x * f + seed.x, y * f + seed.y, z * f + seed.z, params) - RIDGE_MEAN;
      return {
        height: clamp(s[0] + amp * d - bed, 0, 1),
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
