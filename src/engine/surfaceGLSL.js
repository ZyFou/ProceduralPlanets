// ============================================================================
// Shared shading GLSL. ONE source of truth — the terrain material, the ocean /
// cloud / atmosphere passes (PlanetPipeline.js) and the export texture baker
// all include these blocks, so nothing can drift apart.
//
// Include order matters (blocks only declare their own uniforms):
//   NOISE_UNIFORMS + NOISE_FUNCTIONS  (noiseGLSL.js — heightField, gnoise…)
//   TOON_GLSL                         (sun uniforms + optional toon banding)
//   ATMOSPHERE_GLSL                   (needs TOON_GLSL for uSunDir)
//   CLOUD_FIELD_GLSL                  (needs ATMOSPHERE_GLSL)
//   SURFACE_GLSL                      (climate, albedo, to-scale detail)
//
// Colour convention: palette params are sRGB (what the colour picker shows);
// shaders convert to linear albedo and output linear HDR radiance. Exposure,
// tone mapping and the sRGB transfer happen once, in the composite pass.
// ============================================================================

export const TOON_GLSL = /* glsl */ `
uniform float uToonEnabled;
uniform float uToonBands;
uniform float uToonSoftness;
uniform float uSunIntensity;
uniform float uAmbient;
uniform vec3  uSunDir;

// Quantize a diffuse term into hard cartoon bands.
float toonShade(float diff) {
  if (uToonEnabled < 0.5) return diff;
  float bands = max(uToonBands, 1.0);
  float x = diff * bands;
  float f = floor(x);
  float soft = max(uToonSoftness, 0.001) * bands;
  float edge = smoothstep(0.5 - soft, 0.5 + soft, x - f);
  return clamp((f + edge) / bands, 0.0, 1.0);
}
`;

// ---------------------------------------------------------------------------
// Physically based atmosphere helpers. Every length is derived from the
// planet radius in JS (Engine._syncAtmosphere): optical depths match Earth's,
// so the sky, limb glow and sunset reddening look right at ANY planet size.
// Sun transmittance comes from a baked LUT (radius x sun-zenith cosine).
// ---------------------------------------------------------------------------
export const ATMOSPHERE_GLSL = /* glsl */ `
#ifndef PI
#define PI 3.141592653589793
#endif
const float SUN_E = 6.0;           // sun irradiance at intensity 1 (HDR units)
const vec2 LUT_SIZE = vec2(256.0, 64.0);

uniform sampler2D uTransmittanceLUT;
uniform float uAtmoOn;             // 0 = vacuum (no scattering, planet shadow only)
uniform float uAtmoGround;         // scattering ground radius (sea level)
uniform float uAtmoTop;            // top of the atmosphere
uniform vec3  uAtmoRayleigh;       // scattering coefficients per world unit
uniform float uAtmoMie;
uniform vec3  uAtmoOzone;          // absorption per world unit (tent profile)
uniform float uAtmoHR;             // Rayleigh scale height (world units)
uniform float uAtmoHM;             // Mie scale height
uniform vec3  uSkyTint;            // normalised Rayleigh colour (sky light)

float sat(float x) { return clamp(x, 0.0, 1.0); }
vec3 srgbToLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }

// ray / sphere at the origin: (tNear, tFar); tNear > tFar means miss
vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  // Factor the radial difference and recover the smaller root by division.
  // Squared-radius subtraction loses metre-scale clearance on large planets;
  // subtracting the roots also loses nearby water hits at grazing angles.
  float eyeRadius = length(ro);
  float c = (eyeRadius - r) * (eyeRadius + r);
  float h = b * b - c;
  if (h < 0.0) return vec2(1e20, -1e20);
  h = sqrt(h);
  float q = -b - (b < 0.0 ? -h : h);
  float other = abs(q) > 1e-20 ? c / q : -b;
  return vec2(min(q, other), max(q, other));
}

float ozoneDensity(float h) {
  float top = uAtmoTop - uAtmoGround;
  return max(0.0, 1.0 - abs(h - top * 0.25) / (top * 0.15));
}

// transmittance from a point at radius r toward a direction with zenith
// cosine mu, out to space (0 when the planet blocks it, soft penumbra)
vec3 atmoTransmittance(float r, float mu) {
  float y = sat((r - uAtmoGround) / max(uAtmoTop - uAtmoGround, 1e-4));
  vec2 uv = vec2(mu * 0.5 + 0.5, y);
  uv = (uv * (LUT_SIZE - 1.0) + 0.5) / LUT_SIZE;
  return textureLod(uTransmittanceLUT, uv, 0.0).rgb;
}

// direct sun irradiance reaching world point p (planet shadow + reddening)
vec3 sunIrradiance(vec3 p) {
  float r = length(p);
  return atmoTransmittance(r, dot(p / r, uSunDir)) * (SUN_E * uSunIntensity);
}

// diffuse sky light on a surface with normal n at p: blue-tinted, fades out
// across the terminator; a faint floor keeps the night side readable
vec3 skyIrradiance(vec3 p, vec3 n) {
  vec3 up = normalize(p);
  float mu = dot(up, uSunDir);
  float day = smoothstep(-0.22, 0.35, mu);
  vec3 tint = mix(vec3(1.0), uSkyTint, 0.75 * uAtmoOn);
  float facing = 0.62 + 0.38 * dot(n, up);
  vec3 sky = tint * (SUN_E * uSunIntensity * uAmbient * 0.35) * day * facing;
  return sky + vec3(0.004, 0.005, 0.008) * SUN_E;
}

float phaseRayleigh(float mu) { return 3.0 / (16.0 * PI) * (1.0 + mu * mu); }
float phaseHG(float mu, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
}
`;

// ---------------------------------------------------------------------------
// Cloud field — the weather cubemap (baked in PlanetPipeline) drives the
// volumetric raymarch AND the shadows cast on terrain / ocean, so shadows
// always match the clouds above. Sampling a texture keeps the (already big)
// terrain program light on ANGLE/D3D.
// ---------------------------------------------------------------------------
export const CLOUD_FIELD_GLSL = /* glsl */ `
uniform samplerCube uWeatherMap;   // r: cloud field, g: cloud type
uniform samplerCube uWeatherMapNext; // the next evolution keyframe
uniform float uWeatherBlend;       // 0..1 between the two keyframes
uniform highp sampler3D uCloudNoise;   // tileable Worley fbm (r) + Perlin-Worley (g)
uniform highp sampler3D uCloudErosion; // the same Worley fbm alone (detail taps)
uniform float uCloudShapeFreq;     // world-space noise frequencies
uniform float uCloudDetailFreq;
uniform float uCloudCellFreq;      // column / storm-cell noise: cells as wide as the layer is thick
uniform vec3  uCloudWind;
uniform float uCloudCoverage;
uniform float uCloudSoftness;
uniform float uCloudDensity;
uniform float uCloudBottom;        // shell radii (world units)
uniform float uCloudTop;
uniform float uCloudRotation;      // drift angle around the pole axis
uniform vec2  uCloudRotCS;         // its cos / sin (per frame: no trig per lookup)
uniform float uCloudShadowStr;
uniform float uCloudTowering;      // vertical development of convective clouds
uniform float uCloudShear;         // wind shear: lookup offset at the shell top (direction units)

// Regional weather systems (weather.js packs them; uWxCount = 0 costs one
// branch). Each is a spherical cap around a planet-frame centre:
//   A  xyz centre, w cos(radius)
//   B  x 1 / sin(radius), y strength (fades applied), z kind, w spin angle
//   C  x coverage, y rain, z tower, w eye radius (fraction; sign = spin sense)
// kinds: 0 thunderstorm cluster, 1 hurricane, 2 stratiform rain, 3 clear sky
#define MAX_WX 8
uniform int   uWxCount;
uniform vec4  uWxA[MAX_WX];
uniform vec4  uWxB[MAX_WX];
uniform vec4  uWxC[MAX_WX];
uniform float uRainAmount;         // precipitation from dense convective cells
uniform float uRainOn;             // 1 when anything can rain
uniform vec3  uRainColor;
uniform float uRainCam;            // rain where the camera is (CPU, once per frame)

vec3 cloudRotate(vec3 d) {
  return vec3(d.x * uCloudRotCS.x - d.z * uCloudRotCS.y, d.y, d.x * uCloudRotCS.y + d.z * uCloudRotCS.x);
}

// weather at an already-rotated direction: the field evolves by crossfading
// two baked keyframes, so cloud systems grow and dissolve continuously
// instead of popping when a new state is swapped in
vec4 weatherRotated(vec3 dr) {
  return mix(textureLod(uWeatherMap, dr, 0.0), textureLod(uWeatherMapNext, dr, 0.0), uWeatherBlend);
}

vec4 weatherAt(vec3 dir) {
  return weatherRotated(cloudRotate(dir));
}

// 0..1 cloud cover from the weather field and the coverage slider
float cloudCover(vec4 w) {
  float cut = 1.0 - uCloudCoverage;
  float soft = max(uCloudSoftness, 0.01);
  return smoothstep(cut - soft * 0.15, cut + soft + 0.05, w.r);
}

// Zonal wind shear: the upper part of a cloud is carried downstream, so
// towers lean and their tops stream off instead of every column being
// the 2D field extruded straight up. Trade-wind easterlies in the tropics,
// westerlies at mid latitudes. Equivariant under the drift rotation.
vec3 shearOffset(vec3 d, float hf) {
  float lat = abs(d.y);
  float s = mix(-1.0, 1.0, smoothstep(0.42, 0.58, lat)) * (1.0 - smoothstep(0.85, 0.97, lat));
  return vec3(-d.z, 0.0, d.x) * (s * uCloudShear * hf);
}

vec3 rotateAxis(vec3 v, vec3 a, float ang) {
  float c = cos(ang), s = sin(ang);
  return v * c + cross(a, v) * s + a * (dot(a, v) * (1.0 - c));
}

// tangent frame of a system centre (same convention as weather.js)
void wxFrame(vec3 c, out vec3 e1, out vec3 e2) {
  e1 = normalize(cross(c, abs(c.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0)));
  e2 = cross(e1, c);
}

// Weather at a planet-frame unit direction and shell height fraction hf:
//   x cloud cover (coverage slider applied, 0..1)
//   y cloud type  (0 flat stratiform deck .. 1 deep convection)
//   z precipitation (0..1)
//   w column noise inside a system (the cloud pass reuses it for tower
//     heights), -1 elsewhere
// Hurricanes twist the lookup of the background field around their centre
// (rigid spin + a static spiral, so it never winds up over time), then every
// system blends its own structure over the cover.
vec4 cloudWeather(vec3 dir, float hf) {
  vec3 look = dir;
  float vk = 0.0;
  bool inAny = false;
  for (int i = 0; i < MAX_WX; i++) {
    if (i >= uWxCount) break;
    vec4 A = uWxA[i];
    if (dot(dir, A.xyz) <= A.w) continue;
    inAny = true;
    vec4 B = uWxB[i];
    if (abs(B.z - 1.0) > 0.5 || vk > 0.0) continue;
    vec3 e1, e2;
    wxFrame(A.xyz, e1, e2);
    float rr = length(vec2(dot(dir, e1), dot(dir, e2))) * B.x;
    float sense = sign(uWxC[i].w);
    look = rotateAxis(dir, A.xyz, -(B.w + sense * 2.4 * exp(-3.0 * rr)));
    vk = max(1.0 - smoothstep(0.7, 1.0, rr), 1e-4);
  }
  vec3 lk = cloudRotate(look + shearOffset(look, hf));
  vec4 w = weatherRotated(lk);
  if (vk > 0.0 && vk < 0.999) w = mix(weatherRotated(cloudRotate(dir + shearOffset(dir, hf))), w, vk);
  float cov = cloudCover(w);
  float type = w.g;
  float rain = 0.0;
  // system-scale cells (the baked field is far coarser than a storm): ONE
  // noise tap at the column-noise scale (cells about as wide as the clouds
  // are tall), turning with a hurricane's frame; only inside a system
  vec2 cn = vec2(-1.0);
  if (inAny) cn = textureLod(uCloudNoise, lk * uCloudBottom * uCloudCellFreq + uCloudWind * 0.2, 0.0).rg;
  for (int i = 0; i < MAX_WX && inAny; i++) {
    if (i >= uWxCount) break;
    vec4 A = uWxA[i];
    if (dot(dir, A.xyz) <= A.w) continue;
    vec4 B = uWxB[i];
    vec4 C = uWxC[i];
    vec3 e1, e2;
    wxFrame(A.xyz, e1, e2);
    vec2 q = vec2(dot(dir, e1), dot(dir, e2)) * B.x;   // |q| = 1 at the edge
    float rr = length(q);
    // ragged outline (fine cells + the broad background field), always
    // closed before the cap's edge
    float inCap = 1.0 - smoothstep(0.85, 1.0, rr);
    float k = B.y * (1.0 - smoothstep(0.45, 0.95, rr + (cn.r - 0.5) * 0.35 + (w.r - 0.5) * 0.6)) * inCap;
    if (B.z < 0.5) {
      // thunderstorm cluster: a dense mass whose cells set how high each
      // tower climbs (height, not density, varies cell to cell: varying the
      // cover per column would read as vertical stripes)
      float cells = smoothstep(0.45, 0.8, cn.r + 0.28 * (1.0 - rr) + 0.12 * cn.g);
      cov = mix(cov, max(cov, C.x * (0.72 + 0.28 * cells)), k);
      type = mix(type, mix(0.45, 1.0, cells), k * C.z);
      rain += k * C.y * (0.35 + 0.65 * cells);
    } else if (B.z < 1.5) {
      // hurricane: clear eye, towering eyewall, central dense overcast,
      // two log-spiral rain bands broken into cells (in the spinning frame)
      float sense = sign(C.w);
      float eye = abs(C.w);
      float ang = atan(q.y, q.x) - B.w;
      float arms = 0.5 + 0.5 * cos(2.0 * ang * sense + 5.5 * log(max(rr, 1e-3)) + (cn.r - 0.5) * 3.0 + w.r * 1.5);
      float we = (rr - eye * 1.9) / (eye * 1.15);
      float wall = exp(-we * we);
      float cdo = (1.0 - smoothstep(eye * 2.2, 0.42, rr)) * (0.8 + 0.3 * cn.g);
      float bands = smoothstep(0.45, 0.9, arms) * (1.0 - smoothstep(0.5, 1.0, rr)) * smoothstep(eye * 1.5, eye * 4.0, rr)
                  * smoothstep(0.25, 0.6, cn.g + 0.2);
      float s = max(wall, max(cdo, bands * (0.6 + 0.5 * w.r)));
      float eyeClear = 1.0 - smoothstep(eye * 0.8, eye * 1.45, rr);
      // subsiding moats between the bands thin the background clouds
      float kh = B.y * inCap * (1.0 - smoothstep(0.6, 1.0, rr));
      cov = mix(cov, max(cov * mix(1.0, 0.45, sat(rr * 2.0 - 0.4)), sat(s * C.x)), kh);
      cov *= 1.0 - eyeClear * kh;
      type = mix(type, 1.0, kh * C.z * max(wall, cdo * 0.8));
      rain += kh * C.y * s * (1.0 - eyeClear);
    } else if (B.z < 2.5) {
      // stratiform rain front: a long band of flat, thick grey deck
      vec2 qf = vec2(q.x * 0.82 + q.y * 0.57, q.y * 0.82 - q.x * 0.57);
      float re = length(vec2(qf.x, qf.y * 2.4)) + (cn.r - 0.5) * 0.5;
      float kf = B.y * (1.0 - smoothstep(0.45, 0.95, re)) * inCap;
      float deck = C.x * smoothstep(0.2, 0.5, cn.g * 0.7 + 0.32 + 0.2 * w.r);
      cov = mix(cov, max(cov, deck), kf);
      type = mix(type, 0.12 + 0.5 * C.z, kf);
      rain += kf * C.y * deck;
    } else {
      // clear sky: subsiding air dissolves the clouds
      cov *= 1.0 - k * C.x;
      rain *= 1.0 - k;
    }
  }
  if (uRainOn > 0.5) rain += uRainAmount * smoothstep(0.6, 0.95, cov) * smoothstep(0.55, 0.9, type);
  else rain = 0.0;
  return vec4(cov, type, sat(rain), cn.x);
}

// Precipitation alone, for the rain-shaft march: the same systems without
// the hurricane twist or the cell tap (the shafts' own noise breaks them up),
// so each step costs one weather lookup.
float cloudRainAt(vec3 dir) {
  vec4 w = weatherAt(dir);
  float cov = cloudCover(w);
  float rain = 0.0;
  for (int i = 0; i < MAX_WX; i++) {
    if (i >= uWxCount) break;
    vec4 A = uWxA[i];
    float c = dot(dir, A.xyz);
    if (c <= A.w) continue;
    vec4 B = uWxB[i];
    vec4 C = uWxC[i];
    // angular distance as a fraction of the radius (|q| of cloudWeather)
    float rr = sqrt(max(1.0 - c * c, 0.0)) * B.x;
    float k = B.y * (1.0 - smoothstep(0.45, 0.95, rr + (w.r - 0.5) * 0.6)) * (1.0 - smoothstep(0.85, 1.0, rr));
    if (B.z < 0.5) rain += k * C.y * 0.75;
    else if (B.z < 1.5) {
      float eye = abs(C.w);
      rain += k * C.y * (1.0 - smoothstep(0.42, 0.9, rr) * 0.6) * smoothstep(eye * 0.8, eye * 1.45, rr);
    } else if (B.z < 2.5) rain += k * C.y * 0.8 * (1.0 - smoothstep(0.3, 0.7, rr));
    else rain *= 1.0 - k;
  }
  rain += uRainAmount * smoothstep(0.6, 0.95, cov) * smoothstep(0.55, 0.9, w.g);
  return sat(rain);
}

// Vertical extent of the cloud types as fractions of the shell:
// x / y base ramp, z / w top ramp. Stratiform decks stay low and flat,
// cumulus are as tall as wide, cumulonimbus fill the shell. The cores of
// systems (high cover) build higher than their fringes, which shapes domes.
vec4 cloudGradient(float type, float cov) {
  float tt = sat(type * (0.4 + 1.2 * uCloudTowering));
  float top = mix(0.3, 1.0, sat(tt * 0.75 + cov * 0.45));
  // The density fades over most of the column's height. With the coverage
  // remap (density needs base x profile > 1 - cover) this shapes DOMES: a
  // system's thin fringe only holds cloud near the base, its dense core the
  // full height, so outlines round off upward instead of being the cover map
  // extruded into vertical walls. A short ramp would also give flat lids,
  // and lids at different heights read as stacked layers.
  return vec4(0.0, 0.07, top * mix(0.3, 0.15, tt), top);
}

// Per-cell tower heights, shared by the cloud volume and receivers inside it.
vec4 cloudColumnGradient(vec4 w) {
  vec4 g = cloudGradient(w.y, w.x);
  float tt = sat(w.y * (0.4 + 1.2 * uCloudTowering));
  g.w = min(g.w * mix(1.0, mix(0.62, 1.18, w.w), 0.3 + 0.7 * tt), 1.0);
  g.z = min(g.z, g.w * 0.8);
  return g;
}

float cloudProfile(float hf, vec4 g) {
  return smoothstep(g.x, g.y, hf) * (1.0 - smoothstep(g.z, g.w, hf));
}

// fraction of the shell a column of this type fills (shadows, rain)
float cloudColumn(vec4 g) {
  return max(0.5 * (g.z + g.w) - 0.5 * (g.x + g.y), 0.0);
}

// ---- Clouds V2 (cloudModel 'v2', see cloudsV2.js): billowy weather-map
// cumulus. The planet weather above (gw = cloudWeather) still sets where the
// sky is cloudy and with what; the V2 volumes shape the clouds themselves.
uniform float uCloudModel;              // 0 classic, 1 v2
uniform highp sampler3D uNoiseV2;       // r Perlin-Worley, gba Worley fbm
uniform highp sampler3D uWeatherV2;     // r Perlin, g Worley cells, b Perlin (3D tile)
uniform float uV2WeatherFreq;           // weather tiles per world unit
uniform float uV2NoiseFreq;             // shape-noise tiles per world unit
uniform float uV2Warp;
uniform float uV2Edge;
uniform float uV2Detail;
uniform float uV2TopMin;
uniform float uV2Contrast;
uniform float uV2Sigma;                 // extinction per world unit at density 1
uniform vec4  uV2Drift;                 // xyz wind drift (world), w evolution (noise tiles)
uniform vec3  uV2Seed;

float cv2Remap(float v, float a, float b, float c, float d) {
  return c + (v - a) / max(b - a, 1e-4) * (d - c);
}

// local coverage from the planet weather: clear between systems (a few fair
// weather cumulus), overcast inside them
float cloudV2Cover(vec4 gw) {
  return sat(gw.x * 1.08 + uCloudCoverage * 0.22 - 0.06);
}

// V2 density at p (radius r, shell height fraction hf). lod / wlod: mip
// levels of the noise / weather taps (from the march step and pixel
// footprint). detail: erosion taps.
float cloudV2Density(vec3 p, float r, float hf, vec4 gw, float lod, float wlod, bool detail) {
  if (hf <= 0.0 || hf >= 1.0) return 0.0;
  vec3 d = p / r;
  vec3 dr = cloudRotate(d + shearOffset(d, hf));
  // the weather is a 2D field: looked up at the base radius whatever the height
  vec3 wq = (dr * uCloudBottom + uV2Drift.xyz) * uV2WeatherFreq + uV2Seed;
  vec4 w = textureLod(uWeatherV2, wq, wlod);
  float th = mix(1.02, 0.40, cloudV2Cover(gw)) + (1.0 - smoothstep(0.0, 0.08, uCloudCoverage)) * 0.6;
  // empty sky: one fetch and out
  if (w.g * 0.58 + w.r * 0.70 < th - 0.10) return 0.0;

  vec3 nq = (dr * r + uV2Drift.xyz) * uV2NoiseFreq + uV2Seed * 1.37;
  vec4 n = textureLod(uNoiseV2, nq, lod);
  // billow the footprint: warp the weather lookup with the shape noise
  w = textureLod(uWeatherV2, wq + (n.gba - 0.55) * uV2Warp, wlod);
  float sig = w.g * 0.58 + w.r * 0.70 + (n.a - 0.5) * 0.10;
  float cov = smoothstep(th, th + uV2Edge, sig);
  if (cov <= 0.002) return 0.0;

  // dense cores build higher than their fringes: domed tops, flat bases;
  // stratiform weather keeps them low, convective lets them tower
  float typeT = sat(gw.y * (0.4 + 1.2 * uCloudTowering));
  float topH = mix(uV2TopMin, 1.0, sat(cov * 0.85 + (w.b - 0.5) * 0.9)) * mix(0.5, 1.0, typeT);
  float prof = smoothstep(0.0, 0.07, hf) * (1.0 - smoothstep(topH * 0.45, topH, hf));
  float lowF = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
  float base = sat(cv2Remap(n.r, (1.0 - lowF) * uV2Contrast, 1.0, 0.0, 1.0)) * prof;
  float dd = cv2Remap(base, 1.0 - cov * 0.86, 1.0, 0.0, 1.0) * cov;
  if (dd <= 0.0) return 0.0;

  if (detail) {
    // erosion: wispy bases, billowy tops
    vec3 hn = textureLod(uNoiseV2, nq * 5.658 + vec3(0.0, uV2Drift.w * 8.6, 0.0), lod).gba;
    float hfb = hn.r * 0.625 + hn.g * 0.25 + hn.b * 0.125;
    float m = mix(hfb, 1.0 - hfb, sat(hf * 5.0));
    dd = cv2Remap(dd, m * 0.50 * uV2Detail, 1.0, 0.0, 1.0);
    if (dd > 0.0 && dd < 0.35) {
      // finest wisps only where the body thins out
      vec3 hn2 = textureLod(uNoiseV2, nq * 15.93, lod).gba;
      dd = cv2Remap(dd, (1.0 - (hn2.r * 0.6 + hn2.g * 0.4)) * 0.16 * uV2Detail * (1.0 - dd / 0.35),
                    1.0, 0.0, 1.0);
    }
  }
  return sat(dd * 2.6);
}

// Fraction of sunlight blocked by the clouds above world point p: the sun
// ray meets the lookup shell (or starts at the receiver inside the layer),
// and the SAME cover + billow field as the volume
// is looked up there, so even small cumulus cast matching shadows. Their
// darkness follows the column's optical depth (type height x density, rain
// clouds are heavier) and the slant path through the layer: shadows are
// faint under thin fair-weather cumulus, deep under storms, long and dark at
// low sun. rain = precipitation at that point (wet ground).
float cloudShadowRain(vec3 p, out float rain) {
  rain = 0.0;
  if (uCloudShadowStr < 0.005 && uRainOn < 0.5) return 0.0;
  float r = length(p);
  if (r >= uCloudTop) return 0.0;
  if (uCloudModel > 0.5) {
    // V2: the same cumulus field as the volume, its body sampled at a
    // third of the shell height (coarse mips: a soft, matching shadow)
    float thick = uCloudTop - uCloudBottom;
    float hs = max((r - uCloudBottom) / thick, 0.3);
    if (hs >= 1.0) return 0.0;
    float rs = mix(uCloudBottom, uCloudTop, hs);
    vec3 qs = r < rs ? p + uSunDir * raySphere(p, uSunDir, rs).y : p;
    float rq = length(qs);
    vec4 ws = cloudWeather(qs / rq, hs);
    rain = ws.z * (1.0 - hs);
    if (uCloudShadowStr < 0.005) return 0.0;
    float dens = cloudV2Density(qs, rq, hs, ws, 2.0, 1.0, false);
    float mu = max(dot(qs / rq, uSunDir), 0.12);
    float od = dens * uV2Sigma * thick * 0.35 * (1.0 - hs) * (1.0 + ws.z) / sqrt(mu);
    return (1.0 - exp(-od)) * uCloudShadowStr;
  }
  float rm = mix(uCloudBottom, uCloudTop, 0.25);
  // Below the lookup shell the forward exit is overhead. Inside the layer,
  // start at the receiver instead of projecting back down into buried clouds.
  vec3 q = p;
  if (r < rm) {
    vec2 t = raySphere(p, uSunDir, rm);
    q = p + uSunDir * t.y;
  }
  vec3 d = normalize(q);
  vec4 w = cloudWeather(d, 0.0);
  vec4 g = cloudGradient(w.y, w.x);
  float hf = (r - uCloudBottom) / (uCloudTop - uCloudBottom);
  if (hf > 0.0) {
    if (w.w < 0.0) {
      vec3 dc = cloudRotate(d + shearOffset(d, hf));
      w.w = textureLod(uCloudNoise, dc * uCloudBottom * uCloudCellFreq + uCloudWind * 0.2, 0.0).r;
    }
    g = cloudColumnGradient(w);
  }
  // Clip the column's ramps to the terrain height: only the remaining cloud
  // above the surface can block sunlight or rain onto it.
  float column = cloudColumn(max(g, vec4(hf)));
  rain = w.z * sat(column / max(cloudColumn(g), 1e-3));
  if (w.x < 0.01 || uCloudShadowStr < 0.005 || column <= 0.0) return 0.0;
  vec3 dr = cloudRotate(d);
  vec2 n = textureLod(uCloudNoise, dr * length(q) * uCloudShapeFreq + uCloudWind * 0.35, 0.0).rg;
  float base = sat((n.y - (n.x - 1.0)) / (2.0 - n.x));
  float dens = sat((base - (1.0 - w.x)) / max(w.x, 1e-3)) * w.x;
  float mu = max(dot(d, uSunDir), 0.12);
  float od = dens * column * (1.0 + w.z) * uCloudDensity * 14.0 / sqrt(mu);
  return (1.0 - exp(-od)) * uCloudShadowStr;
}

float cloudShadow(vec3 p) {
  float rain;
  return cloudShadowRain(p, rain);
}
`;

// ---------------------------------------------------------------------------
// Lightning (weather.js schedules the strikes): a few point flashes that
// light the cloud volume from inside, and cloud-to-ground bolt polylines.
// Included by the cloud pass and the composite only.
// ---------------------------------------------------------------------------
export const LIGHTNING_GLSL = /* glsl */ `
#define MAX_FLASH 4
#define MAX_BOLT 2
#define BOLT_PTS 8
uniform int  uFlashCount;
uniform vec4 uFlashPos[MAX_FLASH];   // xyz planet-local, w glow radius
uniform vec4 uFlashCol[MAX_FLASH];   // rgb radiance, w 1 = reached the ground
uniform int  uBoltCount;
uniform vec4 uBoltPts[MAX_BOLT * BOLT_PTS];
uniform vec4 uBoltCol[MAX_BOLT];     // rgb radiance, w channel width (world)

// light a flash scatters at p (diffused through the cloud around it)
vec3 flashLight(vec3 p) {
  vec3 L = vec3(0.0);
  for (int i = 0; i < MAX_FLASH; i++) {
    if (i >= uFlashCount) break;
    vec3 d = p - uFlashPos[i].xyz;
    float r = uFlashPos[i].w;
    float x2 = dot(d, d) / (r * r);
    L += uFlashCol[i].rgb * exp(-sqrt(x2) * 1.8) / (1.0 + x2 * 3.0);
  }
  return L;
}
`;

// ---------------------------------------------------------------------------
// Climate noises — also included by the terrain VERTEX shader (which cannot
// take SURFACE_GLSL: it uses screen-space derivatives).
// ---------------------------------------------------------------------------
export const CLIMATE_NOISE_GLSL = /* glsl */ `
uniform float uMoistScale;    // frequency of the moisture field

// Low-frequency climate noises (biome jitter, moisture field). The terrain
// can evaluate them per vertex and interpolate (see materials.js), so they
// also come with their gradient w.r.t. dir (x = value, yzw = gradient).
float jitterNoise(vec3 dir) { return gnoise(dir * 11.0 + uSeedOffset * 0.53); }
vec4 jitterNoiseD(vec3 dir) {
  vec4 n = gnoised(dir * 11.0 + uSeedOffset * 0.53);
  return vec4(n.x, n.yzw * 11.0);
}
float moistNoise(vec3 dir) {
  vec3 q = dir * uMoistScale + uSeedOffset * 1.31 + 31.7;
  return gnoise(q) + 0.5 * gnoise(q * 2.07 + 13.1) + 0.25 * gnoise(q * 4.3 + 5.7);
}
vec4 moistNoiseD(vec3 dir) {
  vec3 q = dir * uMoistScale + uSeedOffset * 1.31 + 31.7;
  vec4 a = gnoised(q), b = gnoised(q * 2.07 + 13.1), c = gnoised(q * 4.3 + 5.7);
  return vec4(a.x + 0.5 * b.x + 0.25 * c.x,
              (a.yzw + b.yzw * (0.5 * 2.07) + c.yzw * (0.25 * 4.3)) * uMoistScale);
}
`;

// ---------------------------------------------------------------------------
// Surface: climate-driven biomes (temperature from latitude + altitude lapse,
// moisture from the Hadley/Ferrel cell pattern + continentality + noise),
// slope-driven rock, temperature-driven snow, and multi-octave world-space
// detail whose octaves fade with the pixel footprint — zooming in reveals new
// detail instead of aliasing, at any planet size.
// ---------------------------------------------------------------------------
export const SURFACE_GLSL = /* glsl */ `
${CLIMATE_NOISE_GLSL}
uniform float uBandSoftness;  // width of biome transitions
uniform float uSnowLine;
uniform float uPolarCaps;
uniform float uBiomeAmount;   // 0 = plain altitude ramp, 1 = full biome map
uniform float uTempBias;      // -1 frozen .. +1 scorching
uniform vec3 uColDeep;
uniform vec3 uColShallow;
uniform vec3 uColSand;
uniform vec3 uColGrass;
uniform vec3 uColForest;
uniform vec3 uColRock;
uniform vec3 uColSnow;
uniform vec3 uColFoam;
uniform vec3 uBioTundra;      // cold  / dry
uniform vec3 uBioSteppe;      // cold  / mid
uniform vec3 uBioTaiga;       // cold  / wet
uniform vec3 uBioShrub;       // temperate / dry   (mid+wet reuse grass/forest)
uniform vec3 uBioDesert;      // hot   / dry
uniform vec3 uBioSavanna;     // hot   / mid
uniform vec3 uBioJungle;      // hot   / wet
// regional biomes (uBiomeVariety): the Whittaker grid's Earth extras
uniform float uBiomeVariety;  // 0 = the plain 3 x 3 grid
uniform vec3 uBioRainforest;  // temperate rainforest: cool, very wet
uniform vec3 uBioRockDesert;  // red rock / gravel desert on hot dry uplands
uniform vec3 uBioSaltFlat;    // salt pans in the driest interior lowlands
uniform vec3 uBioWetland;     // marshes on wet, flat lowlands by the sea
uniform vec3 uBioAlpine;      // alpine meadows above the tree line
uniform float uMetre;         // world units per metre (0 when unset: no metre-sized features)
uniform float uNatural;       // natural colours: graded biomes, thinning vegetation, quiet coasts
// open fresh water at the last surfaceAlbedoL() point (rivers of a simulated
// terrain): x cover 0..1, y depth 0 (bank) .. 1 (mid-stream)
vec2 gSurfWater;

// Height for the rock strata and the waterline (relief units, given the
// analytic height h). h carries float noise of ~1e-4 of the relief, which
// frays metre-thin beds: a shader can define a smoother source (the terrain:
// its interpolated vertex radius). Read only inside the branches that need it
// (a value kept live across the whole terrain shader costs occupancy).
#ifndef STRATA_H
#define STRATA_H(h) (h)
#endif

vec3 lin(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }

float soft01(float edge, float v, float w) {
  return smoothstep(edge - w, edge + w, v);
}

// World-space fractal detail. Octave periods run from ~14 world units down to
// ~0.03 (metres at the default scale); each fades out once it drops below ~2-4 pixels (fp = world units
// per pixel). slope is the self-similar bump gradient (per-octave unit slope).
// Octaves only get finer, so the first fully faded one ends the sum.
// slopeCrag: the same octaves as creases (1 - 2|n|), for bare rock: sharp
// crevices and crags instead of soft bumps, at no extra lookup.
float surfaceDetail(vec3 wp, float fp, out vec3 slope, out vec3 slopeCrag) {
  float v = 0.0;
  slope = vec3(0.0);
  slopeCrag = vec3(0.0);
  float f = 1.0 / 14.0;
  float a = 0.5;
  // (down to a few metres: the octaves under ~3 px are never evaluated)
  for (int i = 0; i < DYN(9); i++) {
    float fade = 1.0 - smoothstep(0.18, 0.45, f * fp);
    if (fade <= 0.0) break;
    vec4 n = gnoised(wp * f + float(i) * 17.31);
    v += n.x * a * fade;
    slope += n.yzw * fade * 0.55;
    slopeCrag -= n.yzw * (fade * 0.55 * (n.x >= 0.0 ? 1.0 : -1.0) * smoothstep(0.0, 0.08, abs(n.x) + 0.02));
    f *= 2.13;
    a *= 0.62;
  }
  return v;
}

float surfaceDetail(vec3 wp, float fp, out vec3 slope) {
  vec3 crag;
  return surfaceDetail(wp, fp, slope, crag);
}

// Drainage erosion (shading): an "erosion filter" after Rune Skovbo
// Johansen, in 3D. Each lattice cell draws stripes that run DOWN the local
// slope (they vary along the contour), as many as the slope is steep; the 8
// nearest cells are blended with smooth trilinear weights that sum to one
// (no cell ever pops in or out). Two octaves: the second follows the slope
// INCLUDING the first's channels, so small gullies branch off and feed the
// larger ones, like a drainage network. Sized from the relief, fading with
// the pixel footprint and on flat ground (level or distant surfaces skip it).
// slopeT = tangential height gradient (rise over run), n = surface normal.
// Returns the channel depth (x, world units: 0 on ribs, < 0 in channels)
// and its tangential gradient (yzw), for the normal and the albedo.
// Natural drainage is not a comb: each cell carves with its own depth (some
// barely at all), so channels fade in and out, merge and split; warp (in
// stripes, from the detail noise) makes them meander; the blended profile is
// sharpened (x^1.5) into narrow chutes between broad ribs.
// Returns the channel depth in [-1, 0] (cell units) and its gradient.
vec4 erosionCell(vec3 q, vec3 dir, float salt, float warp) {
  vec3 b = floor(q - 0.5);
  vec3 t = q - 0.5 - b;
  vec3 u = t * t * (3.0 - 2.0 * t);
  float v = 0.0;
  float A = 0.0;
  float dv = 0.0;
  float wph = warp * 6.2832;
  for (int x = 0; x <= 1; x++)
  for (int y = 0; y <= 1; y++)
  for (int z = 0; z <= 1; z++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 w3 = mix(1.0 - u, u, o);
    vec3 c = b + o;
    vec3 h = hash33(c + salt);
    float k = w3.x * w3.y * w3.z * clamp(h.y * 0.8 + 0.6, 0.0, 1.0);
    float ph = dot(q - (c + 0.5 + h * 0.3), dir) * 6.2832 + (h.z * 3.1416 + wph);
    v += cos(ph) * k;
    A += k;
    dv -= sin(ph) * k;
  }
  float x = clamp((A - v) * 0.5 / max(A, 1e-3), 0.0, 1.0);
  float sx = sqrt(x);
  return vec4(-A * x * sx, dir * (dv * 4.7124 * sx));
}

vec4 erosionGullies(vec3 wp, vec3 n, vec3 slopeT, float fp, float det) {
  float s = length(slopeT);
  float lam = max(uHeightScale * 0.1, 1e-3);
  if (uErosion <= 0.0 || s < 0.12 || fp > lam * 0.22) return vec4(0.0);
  vec4 acc = vec4(0.0);
  vec3 S = slopeT;
  // cliffs: shallower chutes relative to their spacing (the stripes crowd
  // with the slope; full depth would turn them into black slots)
  float amp = 0.11 * min(1.0, 1.0 / (0.2 + s));
  for (int o = 0; o < DYN(2); o++) {
    // stripes per cell ~ 3 x the slope (rise over run)
    vec3 dir = cross(n, S) * 3.0;
    float fade = 1.0 - smoothstep(0.08, 0.22, fp * max(length(dir), 1.0) / lam);
    if (fade <= 0.0) break;
    vec4 e = erosionCell(wp / lam, dir, float(o) * 19.7, det * (1.3 + float(o)));
    float a = amp * lam * fade;
    vec4 g = vec4(e.x * a, e.yzw * (a / lam));
    acc += g;
    // the next octave follows the slope carved so far
    S += g.yzw;
    lam *= 0.42;
    amp *= 0.55;
  }
  // channels only cut real slopes (hillsides and mountain flanks)
  return acc * (uErosion * 2.0 * smoothstep(0.12, 0.5, s));
}

vec4 erosionGullies(vec3 wp, vec3 n, vec3 slopeT, float fp) {
  return erosionGullies(wp, n, slopeT, fp, 0.0);
}

// albedo response: darker, moister channels (vegetation and wet soil collect
// there), lighter worn ribs; snow keeps its colour. On bare rock the chutes
// only stain in places (det breaks the streaks up).
vec3 gullyTone(vec3 albedo, float gully, float snow, float rock, float det) {
  float g = clamp(gully / max(uHeightScale * 0.012, 1e-4), -1.0, 0.0);
  float k = 0.3 * (1.0 - snow) * mix(1.0, sat(0.45 + det * 1.6), rock);
  return albedo * (1.0 + (g + 0.35) * k * step(gully, -1e-6));
}

vec3 gullyTone(vec3 albedo, float gully, float snow) {
  return gullyTone(albedo, gully, snow, 0.0, 0.0);
}

// Caustics on a shallow seabed: the surface ripples focus sunlight into a
// slowly drifting, morphing web (~1.6 m cells). Drawn with the seabed itself
// (exact positions: stable as the camera moves), fading with the depth of
// water and with the pixel footprint (no shimmer from afar). Returns the
// extra share of direct sunlight.
uniform float uCausticOn;       // 1 = water with a visible seabed
uniform vec3  uWaterAbsorb;
float seabedCaustics(vec3 wp, float fp, float depth) {
  if (uCausticOn < 0.5 || depth <= 0.0) return 0.0;
  float s = 1.6 * uMetre;
  float fade = 1.0 - smoothstep(0.06, 0.2, fp / max(s, 1e-9));
  float atten = exp(-depth * uWaterAbsorb.g * 1.5) * smoothstep(0.0, uMetre * 0.3, depth);
  if (fade * atten < 0.01) return 0.0;
  float t = uTime * 0.35;
  vec3 q = wp / s;
  // a slow warp makes the web morph instead of sliding
  vec3 w = vec3(gnoise(q * 0.35 + vec3(0.0, t * 0.5, 0.0)), gnoise(q * 0.35 + vec3(7.1, 0.0, t * 0.5)), 0.0);
  float a = 1.0 - abs(gnoise(q + w * 0.6 + vec3(t * 0.3, 0.0, t * 0.2)));
  float b = 1.0 - abs(gnoise(q * 1.73 - w * 0.5 + vec3(0.0, t * 0.25, -t * 0.3) + 5.3));
  return (pow(a, 6.0) + pow(b, 6.0) * 0.6) * 1.7 * fade * atten;
}

#ifdef PP_SIM_TERRAIN
// Simulated planets (sim/simTerrainProgram.js): the climate is read from the
// simulation's maps instead of being derived from the latitude.
// sea-level temperature (C)
float simSeaTemp(vec3 dir) { return simClimate(dir).r * 80.0 - 40.0 + uTempBias * 22.0; }
// cooling per unit of relief above the sea: 6.5 C / km, the relief spans 15 km
float simLapse() { return 97.5 * max(1.0 - uSeaLevel, 0.05); }
#endif

// temperature 0 (polar) .. 1 (equatorial); altitude lapse cools peaks
float climateTemp(vec3 dir, float rel, float jit) {
#ifdef PP_SIM_TERRAIN
  // the biome grid's bands sit at 0.34 / 0.68: about 4 C and 21 C
  return sat((simSeaTemp(dir) - max(rel - SIM_SHORE_RISE / max(1.0 - uSeaLevel, 0.05), 0.0) * simLapse() + 12.5) / 50.0 + jit * 0.05);
#endif
  float lat = abs(dir.y);
  float t = 1.0 - pow(lat, 1.35) * 1.02 - rel * 0.85 + uTempBias * 0.45 + jit * 0.07;
  t -= smoothstep(0.55, 0.98, lat) * uPolarCaps * 0.3;
  return sat(t);
}

// moisture: wet equator, dry subtropics (~30 deg), wet storm tracks (~60
// deg), dry poles — then continental interiors dry out, coasts stay humid.
// n = moistNoise(dir)
float climateMoist(vec3 dir, float cLow, float jit, float n) {
#ifdef PP_SIM_TERRAIN
  // rain against evaporation, from the simulated winds; onto the biome
  // grid's bands (arid below 0.2, seasonal below 0.42 in the simulation).
  // Rivers water their banks.
  vec4 sc = simClimate(dir);
  float m = sc.g;
  m = m < 0.2 ? m * 1.7 : m < 0.42 ? 0.34 + (m - 0.2) * 1.2727 : 0.62 + (m - 0.42) * 0.655;
  m += smoothstep(0.25, 0.8, sc.a) * 0.22;
  return sat(m + n * 0.1 + jit * 0.05);
#endif
  float latA = asin(clamp(dir.y, -1.0, 1.0));
  float cells = cos(latA * 6.0);
  float interior = smoothstep(0.50, 0.66, cLow);
  return sat(0.55 + cells * 0.2 + n * 0.62 - interior * 0.18 + jit * 0.06);
}

vec3 biomeAlbedo(float temp, float moist) {
  // (natural colours: one biome grades into the next over a whole climate band)
  float w = mix(max(uBandSoftness * 2.0, 0.04), 0.3, uNatural);
  float t1 = soft01(0.34, temp, w);
  float t2 = soft01(0.68, temp, w);
  vec3 dry = mix(lin(uBioTundra), lin(uBioShrub),  t1); dry = mix(dry, lin(uBioDesert),  t2);
  vec3 mid = mix(lin(uBioSteppe), lin(uColGrass),  t1); mid = mix(mid, lin(uBioSavanna), t2);
  vec3 wet = mix(lin(uBioTaiga),  lin(uColForest), t1); wet = mix(wet, lin(uBioJungle),  t2);
  float m1 = soft01(0.34, moist, w);
  float m2 = soft01(0.62, moist, w);
  return mix(mix(dry, mid, m1), wet, m2);
}

// polar ice mask (land ice sheets + sea ice), shared with the ocean pass
float polarIce(vec3 dir, float jit) {
#ifdef PP_SIM_TERRAIN
  // the sea freezes where the simulated climate is cold enough
  float freeze = -4.0 + (uPolarCaps - 0.55) * 18.0;
  return (1.0 - smoothstep(freeze - 1.2, freeze + 1.2, simSeaTemp(dir) + jit * 2.5)) * step(0.01, uPolarCaps);
#endif
  float lat = abs(dir.y) + jit * 0.035;
  float edge = 0.985 - uPolarCaps * 0.22 - max(-uTempBias, 0.0) * 0.2;
  return smoothstep(edge - 0.03, edge + 0.03, lat) * step(0.01, uPolarCaps);
}

// -- exposed rock: sedimentary strata ----------------------------------------
// Real cliffs show beds of uneven thickness and tone, folded, offset by faults
// and weathered into ledges, not a periodic band. Three nested scales: broad
// formations seen from afar (colour only), layers (colour, pinch-outs, ledges)
// and thin beds up close (tone and ledges). Each layer takes its tone, tint
// and hardness from a 1D hash of its index, and a smooth 1D noise stretches
// the index so thicknesses vary ~0.6-3x. Contacts soften to the pixel
// footprint and each scale fades to its mean before it can alias. Only 1D
// hashes: no lattice noise.
float strataHash(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

// Layers of one scale. x = layer coordinate, w = its screen-space rate
// (layers per pixel), lat = a slow lateral field: beds pinch out and thin
// into lenses along the face instead of running as uniform ribbons; brk =
// a faster one that breaks the ledges and their undercut shadows up. Returns
// x tone, y tint (both mean 0, -0.5..0.5), z ledge relief slope dH/dx (H in
// layer thicknesses: hard beds stand proud, soft ones recede), w overhang
// shade (undercut base of a hard bed, the recessed soft bed under it).
vec4 strataScale(float x, float w, float lat, float brk, float salt) {
  float fade = sat(1.5 - w * 3.3);
  if (fade <= 0.0) return vec4(0.0);
  float sx = x * 0.41 + salt;
  float xi = floor(sx), xf = sx - xi;
  float na = strataHash(xi), nb = strataHash(xi + 1.0);
  float xl = x + 1.1 * (mix(na, nb, xf * xf * (3.0 - 2.0 * xf)) - 0.5);
  float dxl = 1.0 + 2.706 * (nb - na) * xf * (1.0 - xf);
  float id = floor(xl), f = xl - id;
  // this bed (x) and the next one up (y)
  vec2 ab = vec2(strataHash(id * 1.37 + salt * 3.1), strataHash(id * 1.37 + 1.37 + salt * 3.1));
  // how much each bed shows here (a few always do, a few rarely)
  vec2 vis = clamp((lat + fract(ab * 7.31) * 1.5) * 2.0 - 0.4, 0.0, 1.0);
  // sharp contacts, softened over ~1.5 px
  float t = sat((f - 1.0) / max(w * dxl * 1.5, 0.03) + 1.0);
  vec2 tn = (ab - 0.5) * vis;
  vec2 tt = (fract(ab * 13.7) - 0.5) * vis;
  // lighter beds are the harder ones (sandstone / limestone over shale);
  // their ledges break off here and there
  float hd = sat(ab.x * 2.4 - 1.2) * vis.x * sat((brk + fract(ab.x * 3.71)) * 1.7 - 0.1);
  float hn = sat(ab.y * 2.4 - 1.2) * vis.y;
  // relief of this bed: steep undercut base, rounded weathered top
  float u1 = min(f * 5.0, 1.0), u2 = sat(f * 2.0 - 1.0);
  float ledge = hd * (30.0 * u1 * (1.0 - u1) * (1.0 - u2 * u2) - 4.0 * u2) * dxl;
  float shade = hd * (1.0 - u1) * (1.0 - u1) + hn * (1.0 - hd) * sat(f * 3.33 - 2.33);
  // the relief and shade sharpen only once a layer spans several pixels
  float fl = sat(1.5 - w * dxl * 5.0);
  return vec4(mix(tn.x, tn.y, t) * fade, mix(tt.x, tt.y, t) * fade, ledge * fl, shade * fl);
}

// Thin beds (the finest scale, seen within ~1 km): tone, undercut shade and
// relief only. Returns x tone, y relief slope, z shade.
vec3 strataBeds(float x, float w, float lat, float brk, float salt) {
  float fade = sat(1.5 - w * 3.3);
  if (fade <= 0.0) return vec3(0.0);
  float sx = x * 0.41 + salt;
  float xi = floor(sx), xf = sx - xi;
  float na = strataHash(xi), nb = strataHash(xi + 1.0);
  float xl = x + 1.1 * (mix(na, nb, xf * xf * (3.0 - 2.0 * xf)) - 0.5);
  float id = floor(xl), f = xl - id;
  float a = strataHash(id * 1.37 + salt * 3.1), b = strataHash(id * 1.37 + 1.37 + salt * 3.1);
  float t = sat((f - 1.0) / max(w * 1.5, 0.03) + 1.0);
  vec2 vis = clamp((lat + fract(vec2(a, b) * 7.31) * 1.5) * 2.0 - 0.4, 0.0, 1.0);
  float hd = sat(a * 2.4 - 1.2) * vis.x * sat((brk + fract(a * 3.71)) * 1.7 - 0.1);
  float u1 = min(f * 5.0, 1.0);
  float fl = sat(1.5 - w * 5.0);
  return vec3(mix((a - 0.5) * vis.x, (b - 0.5) * vis.y, t) * fade, hd * 30.0 * u1 * (1.0 - u1) * fl, hd * (1.0 - u1) * (1.0 - u1) * fl);
}

// Broad formations (seen from a few km): tone and tint with sharp contacts.
vec2 strataBands(float x, float w, float salt) {
  float fade = sat(1.5 - w * 3.3);
  if (fade <= 0.0) return vec2(0.0);
  float sx = x * 0.41 + salt;
  float xi = floor(sx), xf = sx - xi;
  float xl = x + 1.1 * (mix(strataHash(xi), strataHash(xi + 1.0), xf * xf * (3.0 - 2.0 * xf)) - 0.5);
  float id = floor(xl), f = xl - id;
  vec2 ab = vec2(strataHash(id * 1.37 + salt * 3.1), strataHash(id * 1.37 + 1.37 + salt * 3.1));
  float t = sat((f - 1.0) / max(w * 1.5, 0.03) + 1.0);
  vec2 v = vec2(mix(ab.x, ab.y, t), mix(fract(ab.x * 13.7), fract(ab.y * 13.7), t)) - 0.5;
  return v * fade;
}

// Exposed rock colour multiplier. zs: folded / faulted stratigraphic height
// (relief units), zw: its fwidth, wv: the detail noise, which warps each
// scale in proportion to its thickness (thin beds would dissolve into noise
// under the same warp as the thick ones), lat / brk: lateral fields (see
// strataScale), steep: 0 gentle .. 1 cliff, relief: 0 .. 1 where faces are
// steep enough for ledges and overhangs. ledge: relief slope (shading
// normal tilt along the up direction, world units per world unit).
vec3 rockStrata(float zs, float zw, float wv, float lat, float brk, float steep, float relief, out float ledge) {
  // formations (~170 m), layers (~35 m) and beds (~7 m)
  vec2 s0 = strataBands((zs + wv * 0.014) / 0.021, zw / 0.021, 3.1);
  vec4 s1 = strataScale((zs + wv * 0.009) / 0.0043, zw / 0.0043, lat, brk, 11.7);
  vec3 s2 = strataBeds((zs + wv * 0.0035) / 0.00085, zw / 0.00085, lat * 1.3, brk * 1.3, 23.9);
  float k = mix(0.4, 1.0, steep);
  float tone = (s0.x * 0.5 + s1.x * 0.8 + s2.x * 0.45) * k;
  float tint = (s0.y * 1.1 + s1.y * 0.7) * k;
  ledge = (s1.z * 0.09 + s2.y * 0.05) * relief;
  float shade = (s1.w * 0.4 + s2.z * 0.22) * relief;
  // warm iron-stained beds vs grey ones (a cool tint stays near grey)
  vec3 m = vec3(1.0 + tone) * (1.0 + max(tint, 0.0) * vec3(0.42, 0.04, -0.36) + min(tint, 0.0) * vec3(0.16, 0.04, -0.06));
  return m * (1.0 - shade);
}

// linear albedo. det = surfaceDetail value, returns rock/snow cover for
// shading. noiseGiven: jitN / moistN are jitterNoise / moistNoise(dir)
// supplied by the caller (else evaluated here, moisture on land only).
// zw: the screen-space rate of the height (relief units per pixel), for the
// strata anti-aliasing. ledgeOut: strata relief on exposed rock (see
// rockStrata), for the normal.
vec3 surfaceAlbedoL(vec3 dir, float h, float slope, float cLow, float mtn, float det,
                    bool noiseGiven, float jitN, float moistN, float zw,
                    out float rockOut, out float snowOut, out float ledgeOut) {
  float sea = uSeaLevel;
  float jn = noiseGiven ? jitN : jitterNoise(dir);
  float jit = jn * 0.7 + det * 0.6;
  rockOut = 0.0;
  snowOut = 0.0;
  ledgeOut = 0.0;
  gSurfWater = vec2(0.0);

  if (h < sea) {
    // seabed: pale sand on the shelves, darker silt on the abyssal plain
    float depth = (sea - h) / max(sea, 1e-4);
    vec3 sand = lin(uColSand);
    vec3 silt = lin(uColRock) * vec3(0.55, 0.52, 0.5);
    return mix(sand, silt, smoothstep(0.02, 0.3, depth + jit * 0.04)) * (1.0 + det * 0.15);
  }
  float rel = (h - sea) / max(1.0 - sea, 1e-4);
#ifdef PP_SIM_TERRAIN
  vec4 river = gSimRiver;
  // pixel size in cells of the simulation's maps
  float riverPx = max(length(fwidth(dir)) * uSimSize.x / 6.28318531, 1e-4);
#endif

  float temp = climateTemp(dir, rel, jit);
  float moist = climateMoist(dir, cLow, jit, noiseGiven ? moistN : moistNoise(dir));
  // natural colours: the climate wanders at every scale, so no biome border
  // follows a contour line
  float natA = 0.0, natB = 0.0;
  float natC = gnoise(dir * 38.0 + uSeedOffset);
  if (uNatural > 0.0) {
    natA = gnoise(dir * 3.7 + uSeedOffset * 0.71);
    natB = gnoise(dir * 11.0 - uSeedOffset * 0.37);
    moist = sat(moist + uNatural * (natA * 0.15 + natB * 0.1 + natC * 0.06));
    temp = sat(temp + uNatural * (natB * 0.05 - natA * 0.04));
  }
  vec3 plain = mix(lin(uColGrass), lin(uColForest), smoothstep(0.02, 0.25, rel + jit * 0.03));
  vec3 bio = biomeAlbedo(temp, moist);
  float marsh = 0.0;
  float lat = abs(dir.y);
  float line = uSnowLine * (1.0 - lat * lat * 0.85) - uTempBias * 0.25;   // snow line (below)
#ifdef PP_SIM_TERRAIN
  // where the simulated climate reaches -9 C: high on tropical ranges, at
  // the sea toward the poles (the ice sheets)
  line = (simSeaTemp(dir) + 9.0) / simLapse() * (uSnowLine / 0.62);
#endif
  if (uBiomeVariety > 0.0) {
    float v = uBiomeVariety;
    float bw = max(uBandSoftness * 2.0, 0.04);
    // temperate rainforest: cool, very wet (windward coasts and ranges)
    float rf = soft01(0.78, moist, bw) * soft01(0.22, temp, bw) * (1.0 - soft01(0.62, temp, bw));
    bio = mix(bio, lin(uBioRainforest), rf * v);
    // hot deserts: red rock and gravel on the uplands, sand in the basins
    float hotDry = soft01(0.60, temp, bw) * (1.0 - soft01(0.32, moist, bw));
    float upland = smoothstep(0.10, 0.32, rel + jit * 0.08 + det * 0.05) * smoothstep(-0.25, 0.3, jit);
    bio = mix(bio, lin(uBioRockDesert), hotDry * upland * 0.85 * v);
    // salt pans: the driest, flattest interior lowlands
    float salt = (1.0 - soft01(0.15, moist, bw * 0.6)) * soft01(0.45, temp, bw)
               * (1.0 - smoothstep(0.015, 0.05, slope)) * (1.0 - smoothstep(0.03, 0.09, rel + det * 0.02))
               * smoothstep(0.52, 0.6, cLow);
    bio = mix(bio, lin(uBioSaltFlat), salt * v);
    // wetlands: wet, flat ground just above the sea
    marsh = soft01(0.58, moist, bw) * soft01(0.25, temp, bw)
          * (1.0 - smoothstep(0.004, 0.04, rel + det * 0.01)) * (1.0 - smoothstep(0.02, 0.07, slope)) * v;
    bio = mix(bio, lin(uBioWetland), marsh);
    // alpine meadows: above the tree line, under the rock and snow
    float alp = smoothstep(line - 0.42, line - 0.26, rel + jit * 0.03) * soft01(0.30, moist, bw)
              * soft01(0.12, temp, bw) * (1.0 - smoothstep(0.25, 0.45, slope));
    bio = mix(bio, lin(uBioAlpine), alp * v);
  }
  vec3 col = mix(plain, bio, sat(uBiomeAmount));
  if (uNatural > 0.0) {
    float hot = smoothstep(0.4, 0.72, temp);
    float arid = 1.0 - smoothstep(0.16, 0.46, moist);
    float lush = smoothstep(0.5, 0.86, moist);
    // deserts are never one colour: pale sand seas in the basins, darker
    // stony plains and red rock on the higher ground
    vec3 sandC = lin(uBioDesert);
    vec3 stony = mix(sandC * vec3(0.6, 0.53, 0.47), lin(uBioRockDesert) * 0.85, smoothstep(-0.1, 0.45, natA - natC * 0.3));
    vec3 waste = mix(sandC * 1.06, stony, smoothstep(-0.2, 0.35, natB + natC * 0.4 + rel * 2.0 + jit * 0.3));
    col = mix(col, waste, arid * hot * 0.85 * uNatural);
    // bare ground of this climate: pale earth in the heat, brown in the
    // cold. It shows through where plants thin out: toward the tree line,
    // on slopes, in patches of every size where rain is short.
    vec3 soil = mix(lin(uBioTundra), sandC, smoothstep(0.3, 0.75, temp)) * vec3(0.8, 0.74, 0.68);
    float thin = smoothstep(0.1, 0.45, rel + natB * 0.05 + jit * 0.04) * 0.55
               + smoothstep(0.06, 0.22, slope) * 0.3
               + sat(0.45 - natB * 0.9 - natC * 0.6 - jn * 0.4) * 0.45 * (1.0 - smoothstep(0.5, 0.8, moist));
    col = mix(col, soil, sat(thin) * (1.0 - arid * hot) * uNatural * 0.85);
    // seen from above, plants are darker and greyer than a paint swatch,
    // and a closed canopy darker still
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float green = sat((col.g - max(col.r, col.b)) * 10.0);
    vec3 nat = mix(vec3(lum), col, 0.8) * (1.0 - green * (0.14 + lush * 0.2));
    col = mix(col, nat * (0.96 + natA * 0.1 + natB * 0.08 + jn * 0.07), uNatural);
  }

  // vegetation density / soil variation at every scale
  col *= 1.0 + det * 0.22;
  col = mix(col, col * vec3(1.12, 1.0, 0.82), sat(natC * 0.8 + 0.2) * 0.35);

  // beaches: only on low, flat coasts
  float beach = (1.0 - smoothstep(0.004, mix(0.03, 0.014, uNatural), rel + det * 0.012)) * (1.0 - smoothstep(0.05, 0.16, slope)) * (1.0 - marsh);
  // (natural colours: sand only on the driest half of the coasts, and
  // narrower: not a pale line around every continent)
  beach *= 1.0 - uNatural * (0.45 + 0.5 * smoothstep(0.3, 0.6, moist + natB * 0.2));
  col = mix(col, lin(uColSand), beach);

  // thresholds widen with the screen-space rate of change: no sub-pixel
  // sparkle on distant ridgelines
  float fwRel = fwidth(rel);
  float aaR = min(fwRel * 1.5, 0.2);

  // snow: altitude snow line that drops toward the poles and in cold
  // climates; steep faces (over ~35-40 degrees) shed it: rock shows through
  float snow = smoothstep(line - 0.04 - aaR, line + 0.04 + aaR, rel + det * 0.035);
  snow *= 1.0 - smoothstep(0.17, 0.36 + aaR, slope + det * 0.04);
  snow *= 1.0 - smoothstep(1.0, 1.1, uSnowLine);   // >1.1 = no altitude snow
#ifndef PP_SIM_TERRAIN
  snow = max(snow, polarIce(dir, jit));
#endif

  // bare rock: steep slopes and high ranges above the tree line; the sea
  // undercuts steep shores into bare cliffs
  // (uCausticOn: a real water sea, not a dry or lava world)
  float coast = (1.0 - smoothstep(0.035, 0.11, rel + det * 0.03)) * uCausticOn;
  float sl = slope + det * 0.08;
  float rock = max(max(smoothstep(0.16, 0.38, sl), smoothstep(0.1, 0.26, sl) * coast),
                   smoothstep(0.30 - aaR, 0.55 + aaR, rel + mtn * 0.12 + det * 0.04) * 0.9);
  // cliff: bedrock faces; the gentler rock around them (feet and shoulders
  // of the faces, high plateaus) is a mantle of paler talus and scree
  float cliff = max(smoothstep(0.2, 0.36, sl), smoothstep(0.13, 0.26, sl) * coast);
  // (both estimates of the height's screen rate run high: the given one at
  // oblique views, fwidth(h) up close where the float noise dominates)
  zw = min(zw, fwRel * (1.0 - sea));
  vec3 rockCol = lin(uColRock) * (1.0 + det * 0.25);
  if (rock > 0.002) {
    vec3 scree = vec3(1.16, 1.15, 1.13) * (1.0 + det * 0.3);
    vec3 strata = vec3(1.0);
    // bedrock only where it shows: faces, not under the snow, within a few
    // km (fades out by ~12 m of height per pixel: farther, the branch would
    // cost more than the faint formation colours it adds)
    float sk = 1.0 - smoothstep(0.06, 0.12, zw * uHeightScale);
    if (cliff * (1.0 - snow) * sk > 0.01) {
      float ledge;
      float steep = max(smoothstep(0.12, 0.36, sl), smoothstep(0.08, 0.24, sl) * coast);
      // stratigraphic height: layers folded over tens of km (jn), offset
      // across faults (near-vertical, slightly wavy planes ~600 m apart, each
      // block shifted at random); rockStrata adds the detail warp
      float fb = floor(dot(dir, vec3(0.62, 0.21, -0.75)) * uRadius / max(uHeightScale * 0.07, 1e-4) + det * 0.8);
      float zs = STRATA_H(h) + jn * 0.04 + (strataHash(fb + 5.3) - 0.5) * 0.008;
      // lateral fields: which beds show, where their ledges break off;
      // ledges and overhangs only on real faces (on gentler ground the bed
      // contacts would ring every bump like contour lines)
      strata = mix(strata, rockStrata(zs, zw, det, det * 2.4 + jn * 0.8, det * 6.0,
                                      steep, smoothstep(0.2, 0.4, sl), ledge), sk);
      ledgeOut = ledge * sk * cliff * rock * (1.0 - snow);
    }
    rockCol *= mix(scree, strata, cliff);
  }
  col = mix(col, rockCol, rock);
  rockOut = rock;

  // steep coasts: the waves scour and bleach the rock at the waterline: a
  // dark wet strip at the sea, pale salt-washed rock in the splash zone
  // (metres: uMetre; skipped when it is unset)
  float splash = 5.0 + 11.0 * sat(0.5 + jit * 0.8 + det * 1.5);
  if ((h - sea) * uHeightScale < (splash + 1.0) * uMetre && uCausticOn > 0.5) {
    float mAbove = (STRATA_H(h) - sea) * uHeightScale / uMetre;
    float mw = zw * uHeightScale / uMetre;
    float face = smoothstep(0.05, 0.16, sl) * (1.0 - smoothstep(0.25, 1.0, mw / splash));
    float wet = 1.0 - smoothstep(0.4, 1.6, mAbove);
    float pale = smoothstep(0.8, 2.2, mAbove) * (1.0 - smoothstep(splash * 0.55, splash, mAbove));
    vec3 rc = lin(uColRock);
    vec3 bleach = mix(rc, vec3(dot(rc, vec3(0.3, 0.55, 0.15))) * vec3(1.03, 1.0, 0.95), 0.6) * 1.8 * (1.0 + det * 0.3);
    col = mix(col, bleach, pale * face * 0.85);
    col *= 1.0 - wet * face * vec3(0.45, 0.38, 0.42);
  }

  col = mix(col, lin(uColSnow) * (1.0 + det * 0.05), snow);
  snowOut = snow;
#ifdef PP_SIM_TERRAIN
  if (river.w > 0.5) {
    // the share of the pixel the river covers: a ribbon of water up close, a
    // fine line from orbit
    float cover = sat((min(river.x + 0.5 * riverPx, river.y) - max(river.x - 0.5 * riverPx, -river.y)) / riverPx);
    float depth = sat(1.0 - river.x / max(river.y, 1e-4));
    // damp earth along the banks
    col *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.04 + riverPx, river.x - river.y)) * (1.0 - snow);
    // (a river finer than a pixel: its mean depth, not the bank's)
    depth = mix(0.85, depth, smoothstep(0.5, 2.0, river.y / riverPx));
    // the bed seen through the water, as in the sea's shallows: tinted over
    // the banks' shoals, the water's own colour midstream
    vec3 through = pow(lin(uColShallow), vec3(0.4 + depth * 3.0));
    vec3 body = lin(uColDeep) * 2.5 + lin(uColShallow) * 0.05;
    vec3 water = mix(col, lin(uColSand), 0.4) * through + body * (1.0 - through);
    // (frozen over in the cold)
    water = mix(water, lin(uColSnow) * 0.9, snow * 0.92);
    col = mix(col, water, cover);
    rockOut *= 1.0 - cover;
    gSurfWater = vec2(cover * (1.0 - snow), depth);
  }
#endif
  return col;
}

vec3 surfaceAlbedoN(vec3 dir, float h, float slope, float cLow, float mtn, float det,
                    bool noiseGiven, float jitN, float moistN,
                    out float rockOut, out float snowOut) {
  float ledge;
  return surfaceAlbedoL(dir, h, slope, cLow, mtn, det, noiseGiven, jitN, moistN, fwidth(h), rockOut, snowOut, ledge);
}

vec3 surfaceAlbedo(vec3 dir, float h, float slope, float cLow, float mtn, float det,
                   out float rockOut, out float snowOut) {
  return surfaceAlbedoN(dir, h, slope, cLow, mtn, det, false, 0.0, 0.0, rockOut, snowOut);
}
`;
