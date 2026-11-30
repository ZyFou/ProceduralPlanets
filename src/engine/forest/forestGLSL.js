// ============================================================================
// Forest shaders. See PlanetForest.js for the pipeline:
//   placement  one texel per tree candidate (RGBA32F atlas of 32 x 32 tiles):
//              xyz = planet-local position on the ground, w = packed traits
//              (0 = no tree). Evaluated with the TERRAIN's own height field
//              and climate, so trees stand on the drawn ground and follow
//              its biomes (graph terrains and painted heights included).
//   mesh       full trees near the camera (instances read back from the
//              placement atlas)
//   impostor   farther trees: camera-facing quads sampling a hemi-octahedral
//              atlas baked from the same meshes (3 nearest views blended),
//              drawn straight from the placement atlas in chunks of 64
//              candidates, so the CPU never touches them one by one
// ============================================================================

// Tree cover from the climate (shared by the placement pass and the
// terrain's forest-floor shading). Needs SURFACE_GLSL.
export const TREE_UNIFORMS_GLSL = /* glsl */ `
uniform float uTreeDensity;     // 0 = no trees
uniform float uTreeH;           // tree height (world units)
uniform vec4  uTreeRanges;      // mesh range, full-density range, max range, mesh fade band
uniform vec3  uLeafCol[4];      // linear foliage colour per species
uniform float uTreeShadowOn;    // tree shadow maps drawn this frame (TREE_SHADOW_GLSL)
uniform vec4  uShadowInfo;      // texel (uv), cascade 0 / 1 texel size (world), far cascade radius
`;

// Tree shadows: two sun shadow maps around the camera (PlanetForest renders
// the impostors into them). Plain depth textures compared by hand (4-tap
// bilinear PCF): a shadow sampler left unbound would fail the draw.
export const TREE_SHADOW_GLSL = /* glsl */ `
uniform mat4  uShadowMat0;      // planet-local -> shadow map uv + depth
uniform mat4  uShadowMat1;
uniform sampler2D uShadowMap0;
uniform sampler2D uShadowMap1;

float shadowPCF(sampler2D m, vec3 c) {
  float texel = uShadowInfo.x;
  vec2 p = c.xy / texel - 0.5;
  vec2 f = fract(p);
  vec2 b = (floor(p) + 0.5) * texel;
  float s00 = step(c.z, texture2D(m, b).r);
  float s10 = step(c.z, texture2D(m, b + vec2(texel, 0.0)).r);
  float s01 = step(c.z, texture2D(m, b + vec2(0.0, texel)).r);
  float s11 = step(c.z, texture2D(m, b + vec2(texel)).r);
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}

// sunlight reaching wp past the trees (1 = lit); bias (world units) lifts
// the receiver toward the sun: a few texels for the ground, more for leaves
// (their own crown is not their shadow). Leaves pass and scatter some of
// the light on: a canopy's shade is never black.
float treeShadowRaw(vec3 wp, float bias);
float treeShadow(vec3 wp, float bias) {
  return mix(0.22, 1.0, treeShadowRaw(wp, bias));
}

float treeShadowRaw(vec3 wp, float bias) {
  if (uTreeShadowOn < 0.5) return 1.0;
  vec3 c0 = (uShadowMat0 * vec4(wp + uSunDir * (bias + uShadowInfo.y * 2.0), 1.0)).xyz;
  vec2 e0 = min(c0.xy, 1.0 - c0.xy);
  if (min(e0.x, e0.y) > 0.02 && c0.z < 1.0) {
    float s = shadowPCF(uShadowMap0, c0);
    // hand over to the far cascade at the edge
    float k = smoothstep(0.02, 0.1, min(e0.x, e0.y));
    if (k > 0.999) return s;
    vec3 c1 = (uShadowMat1 * vec4(wp + uSunDir * (bias + uShadowInfo.z * 2.0), 1.0)).xyz;
    return mix(shadowPCF(uShadowMap1, c1), s, k);
  }
  vec3 c1 = (uShadowMat1 * vec4(wp + uSunDir * (bias + uShadowInfo.z * 2.0), 1.0)).xyz;
  vec2 e1 = min(c1.xy, 1.0 - c1.xy);
  if (min(e1.x, e1.y) <= 0.0 || c1.z >= 1.0) return 1.0;
  return mix(1.0, shadowPCF(uShadowMap1, c1), smoothstep(0.0, 0.12, min(e1.x, e1.y)));
}
`;

export const TREE_COVER_GLSL = /* glsl */ `

// smooth 3D value-ish noise from gnoise, in world units of the tree height
float treeClump(vec3 wp) {
  float a = gnoise(wp / (uTreeH * 70.0) + uSeedOffset * 0.31);
  float b = gnoise(wp / (uTreeH * 16.0) + uSeedOffset * 0.77);
  return a * 0.75 + b * 0.45;
}

// tree cover 0..1 at a land point (h = height01 with paint, slope = 1 - n.up)
// species: weights (broadleaf, tropical, conifer, palm), summing to 1
// dry: 0 lush .. 1 parched (foliage tint), cold: 0 .. 1
// noiseGiven: jitN / moistN are jitterNoise / moistNoise(dir) from the caller
float treeCoverN(vec3 dir, float h, float slope, float cLow, float mtn,
                 bool noiseGiven, float jitN, float moistN,
                 out vec4 species, out float dry, out float cold) {
  species = vec4(1.0, 0.0, 0.0, 0.0);
  dry = 0.0;
  cold = 0.0;
  float sea = uSeaLevel;
  if (h <= sea || uTreeDensity <= 0.0) return 0.0;
  float rel = (h - sea) / max(1.0 - sea, 1e-4);
  float jit = (noiseGiven ? jitN : jitterNoise(dir)) * 0.7;
  float temp = climateTemp(dir, rel, jit);
  float moist = climateMoist(dir, cLow, jit, noiseGiven ? moistN : moistNoise(dir));
  float lat = abs(dir.y);
  float line = uSnowLine * (1.0 - lat * lat * 0.85) - uTempBias * 0.25;

  // biome map: forests need water and warmth; savannas keep scattered trees
  float forest = smoothstep(0.26, 0.5, moist);
  float savanna = 0.14 * smoothstep(0.16, 0.32, moist);
  float biome = max(forest, savanna) * smoothstep(0.05, 0.2, temp);
  // the plain altitude ramp (biomeAmount 0): wooded from the coast up
  float plain = smoothstep(0.0, 0.08, rel);
  float cover = mix(plain, biome, sat(uBiomeAmount));
  // tree line: forests thin out into the alpine meadows below the snow
  cover *= 1.0 - smoothstep(line - 0.36, line - 0.2, rel + jit * 0.03);
  // bare rock: steep faces and the high ranges
  // (the sea undercuts steep shores into bare cliffs: the terrain's
  // coastal rock, surfaceAlbedoL)
  float coastal = (1.0 - smoothstep(0.035, 0.11, rel)) * uCausticOn;
  float rock = max(max(smoothstep(0.2, 0.42, slope), smoothstep(0.12, 0.28, slope) * coastal),
                   smoothstep(0.3, 0.55, rel + mtn * 0.12) * 0.9);
  cover *= (1.0 - rock) * (1.0 - rock);
  cover *= 1.0 - polarIce(dir, jit);
  // not on the beach itself (palms excepted, below)
  float shore = smoothstep(0.0015, 0.009, rel);

  // forests come in stands with clearings; sparse cover clumps into groves
  float clump = treeClump(dir * uRadius);
  cover *= smoothstep(-0.55, 0.15, clump + (cover - 0.5) * 1.2);

  // species by climate
  float conifer = max(1.0 - smoothstep(0.26, 0.42, temp), smoothstep(line - 0.5, line - 0.3, rel));
  float tropical = smoothstep(0.56, 0.72, temp) * smoothstep(0.45, 0.68, moist);
  float coast = 1.0 - smoothstep(0.004, 0.035, rel);
  float palm = smoothstep(0.6, 0.76, temp) * (coast * 0.85 + 0.3 * (1.0 - smoothstep(0.3, 0.55, moist)));
  conifer = sat(conifer);
  tropical *= 1.0 - conifer;
  palm *= 1.0 - conifer;
  float broad = max(1.0 - conifer - tropical - palm, 0.0);
  species = vec4(broad, tropical, conifer, palm) / max(broad + tropical + conifer + palm, 1e-4);
  dry = 1.0 - smoothstep(0.25, 0.62, moist);
  cold = 1.0 - smoothstep(0.15, 0.5, temp);
  // palms reach down onto the sand
  float beachPalm = species.w * (1.0 - shore) * smoothstep(0.0003, 0.002, rel) * 0.5;
  return sat(max(cover * shore, beachPalm) * uTreeDensity);
}

float treeCover(vec3 dir, float h, float slope, float cLow, float mtn,
                out vec4 species, out float dry, out float cold) {
  return treeCoverN(dir, h, slope, cLow, mtn, false, 0.0, 0.0, species, dry, cold);
}

// the ground under the trees: shaded forest floor up close; from afar,
// where the drawn trees thin out and end, the canopy's own colour (the
// species mix, darkened by the shade inside the crowns) so the forest goes
// on past the last impostor
vec3 forestFloor(vec3 albedo, float cover, vec4 species, float dist) {
  // (where tree shadows are drawn they do the shading: a lighter litter tint)
  float shaded = uTreeShadowOn * (1.0 - smoothstep(uShadowInfo.w * 0.7, uShadowInfo.w, dist));
  // leaf litter, moss and soil under the trees (the biome's forest colour
  // is the canopy seen from afar: far too dark for the ground itself)
  vec3 litter = mix(vec3(0.11, 0.09, 0.055), albedo * 2.2, 0.35);
  vec3 floorCol = mix(albedo * vec3(0.42, 0.5, 0.38), litter, shaded);
  vec3 canopy = (uLeafCol[0] * species.x + uLeafCol[1] * species.y + uLeafCol[2] * species.z + uLeafCol[3] * species.w) * 0.42;
  vec3 ground = mix(floorCol, canopy, smoothstep(uTreeRanges.y * 0.6, uTreeRanges.z * 0.9, dist));
  return mix(albedo, ground, sat(cover * 1.3));
}
`;

// Placement: one fragment per candidate. Candidates are stored in rank
// order: texel k of a tile holds the k-th cell of a bit-reversed Morton
// sequence, so ANY prefix of a tile is an even subset (the far field draws
// and bakes only a prefix). Tiles live on an equal-angle cube map.
export const TREE_PLACE_GLSL = /* glsl */ `
uniform vec4  uTile;            // equal-angle origin (a0, b0), angular size, face
uniform vec2  uSlot;            // atlas texel origin of the tile
uniform float uTileSeed;
uniform float uAccept;          // candidate density correction ((spacing ratio)^2)

const vec3 TF_N[6] = vec3[6](vec3(1,0,0), vec3(-1,0,0), vec3(0,1,0), vec3(0,-1,0), vec3(0,0,1), vec3(0,0,-1));
const vec3 TF_U[6] = vec3[6](vec3(0,0,-1), vec3(0,0,1), vec3(1,0,0), vec3(1,0,0), vec3(1,0,0), vec3(-1,0,0));
const vec3 TF_V[6] = vec3[6](vec3(0,1,0), vec3(0,1,0), vec3(0,0,-1), vec3(0,0,1), vec3(0,1,0), vec3(0,1,0));

ivec2 rankCell(int k) {
  int r = 0;
  for (int i = 0; i < 10; i++) r |= ((k >> i) & 1) << (9 - i);
  int x = 0, y = 0;
  for (int i = 0; i < 5; i++) {
    x |= ((r >> (2 * i)) & 1) << i;
    y |= ((r >> (2 * i + 1)) & 1) << i;
  }
  return ivec2(x, y);
}

void main() {
  ivec2 t = ivec2(gl_FragCoord.xy - uSlot);
  int k = t.y * 32 + t.x;
  ivec2 cell = rankCell(k);
  // (hash33 is signed: -1 .. 1)
  vec3 hs = hash33(vec3(vec2(cell) * 1.37, uTileSeed)) * 0.5 + 0.5;
  vec2 ab = uTile.xy + (vec2(cell) + 0.1 + 0.8 * hs.xy) * (uTile.z / 32.0);
  int face = int(uTile.w + 0.5);
  vec2 tn = tan(ab);
  vec3 dir = normalize(TF_N[face] + tn.x * TF_U[face] + tn.y * TF_V[face]);

  vec3 grad;
  float cLow, mtn;
  float h = heightField(dir, grad, cLow, mtn);
  float ph = paintHeight(dir);
  float r = uRadius + h * uHeightScale + ph;
  vec3 fg = grad * uHeightScale + paintGradient(dir);
  h += ph / max(uHeightScale, 1e-6);
  vec3 gt = fg - dir * dot(fg, dir);
  vec3 n = normalize(dir - gt / r);
  float slope = 1.0 - clamp(dot(n, dir), 0.0, 1.0);

  // equal-angle cells shrink toward the face edges (area ~ 0.71 .. 1):
  // accept in proportion for an even density
  vec2 s2 = 1.0 + tn * tn;
  float area = s2.x * s2.y / pow(1.0 + tn.x * tn.x + tn.y * tn.y, 1.5);

  vec4 sp;
  float dry, cold;
  float cover = treeCover(dir, h, slope, cLow, mtn, sp, dry, cold);
  // full cover: one tree per (0.38 H)^2 — the crowns (~0.65 H across)
  // overlap into a closed canopy with a few gaps
  if (hs.z >= cover * area * uAccept) { gl_FragColor = vec4(0.0); return; }

  vec3 h2 = hash33(vec3(vec2(cell) * 0.73 + 5.1, uTileSeed + 3.7)) * 0.5 + 0.5;
  float u = h2.x;
  int species = u < sp.x ? 0 : u < sp.x + sp.y ? 1 : u < sp.x + sp.y + sp.z ? 2 : 3;
  // stunted near the tree line and on poor (dry / steep) ground
  float size = (0.78 + 0.44 * h2.y) * (1.0 - 0.3 * dry - 0.35 * smoothstep(0.1, 0.3, slope));
  int sizeBits = int(clamp((size - 0.5) / 0.9 * 31.0 + 0.5, 0.0, 31.0));
  // foliage tint: lush green -> olive / yellow when dry, darker when cold,
  // and every tree a little different
  vec3 v = hash33(vec3(vec2(cell) * 2.11, uTileSeed + 9.3)) * 0.5;
  vec3 tint = vec3(1.0) + v.x * 0.16 + vec3(v.y, v.z, -v.y) * 0.08;
  tint *= mix(vec3(1.0), vec3(1.22, 1.08, 0.62), dry * 0.75);
  tint *= mix(vec3(1.0), vec3(0.78, 0.86, 0.95), cold * 0.6);
  ivec3 tb = ivec3(clamp((tint - 0.55) / 0.9 * 15.0 + 0.5, 0.0, 15.0));
  int rot = int(h2.z * 32.0) & 31;
  int packed = species | (sizeBits << 2) | (tb.r << 7) | (tb.g << 11) | (tb.b << 15) | (rot << 19);
  // trunks sink a little into slopes (the ground mesh is only an
  // approximation of the height field between its vertices)
  float sink = uTreeH * (0.02 + slope * 0.25);
  gl_FragColor = vec4(dir * (r - sink), float(packed + 1));
}
`;

// shared by the mesh and impostor programs
export const TREE_COMMON_GLSL = /* glsl */ `
uniform vec4  uSpecies[4];      // impostor sphere: x centre height, y radius (tree heights)
uniform vec3  uBarkCol;
uniform float uTreeWind;
uniform vec3  uViewPos;         // the viewer (LOD distances; the shadow pass looks from the sun)

struct Tree {
  vec3 pos;
  vec3 up, T, B;                // local frame: model x -> T, y -> up, z -> B
  int species;
  float size;
  vec3 tint;
};

Tree decodeTree(vec4 tx) {
  Tree t;
  int p = int(tx.w + 0.5) - 1;
  t.pos = tx.xyz;
  t.species = p & 3;
  t.size = 0.5 + float((p >> 2) & 31) / 31.0 * 0.9;
  t.tint = 0.55 + vec3(float((p >> 7) & 15), float((p >> 11) & 15), float((p >> 15) & 15)) / 15.0 * 0.9;
  float a = float((p >> 19) & 31) / 32.0 * 6.2831853;
  t.up = normalize(tx.xyz);
  vec3 ref = abs(t.up.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t0 = normalize(cross(ref, t.up));
  vec3 b0 = cross(t0, t.up);
  t.T = t0 * cos(a) + b0 * sin(a);
  t.B = cross(t.T, t.up);
  return t;
}

// far-field thinning: full density inside uTreeRanges.y, then a falling
// share of the candidates (the rank prefix), drawn a little larger
float treeKeep(float d) {
  float k = uTreeRanges.y / max(d, 1e-4);
  return min(1.0, k * k);
}

float treeIgn(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// sway: the crown leans with the gusts, leaves flutter
vec3 treeWind(vec3 wp, Tree t, float w, float scale) {
  float ph = dot(t.pos, vec3(0.37, 0.71, 0.53)) / max(uTreeH, 1e-4);
  float gust = sin(uTime * 0.9 + ph) * 0.6 + sin(uTime * 2.3 + ph * 1.7) * 0.25;
  float flutter = sin(uTime * 7.0 + dot(wp, vec3(13.0, 17.0, 11.0)) / max(uTreeH, 1e-4)) * 0.15;
  return (t.T * (gust + flutter) + t.B * flutter * 0.6) * (w * w * 0.025 * scale * uTreeWind);
}

// foliage lighting: wrapped diffuse (light scatters through the crown),
// back-lit translucency, sky light occluded inside the crown
vec3 treeShade(vec3 albedo, vec3 n, vec3 v, vec3 wp, float ao, float leaf, vec3 sun) {
  float ndl = dot(n, uSunDir);
  float wrap = mix(0.0, 0.4, leaf);
  float diff = max((ndl + wrap) / (1.0 + wrap), 0.0);
  // inner leaves are shaded by the outer ones
  float shadow = mix(1.0, smoothstep(0.25, 0.95, ao), 0.85);
  float back = leaf * (pow(sat(dot(-v, uSunDir)), 4.0) * 0.6 + sat(-ndl) * 0.2) * shadow;
  vec3 sky = skyIrradiance(wp, n) * (0.35 + 0.65 * ao);
  return albedo * (sun * (diff * shadow + back * vec3(0.9, 1.05, 0.55)) + sky) / PI;
}
`;

// ------------------------------------------------------------------ mesh
export const TREE_MESH_VERTEX = /* glsl */ `
attribute float aLeaf;
attribute float aAO;
attribute vec3  aCanopy;
attribute float aWind;
attribute vec4  iTree;          // placement texel
varying vec2  vUv;
varying float vLeaf;
varying float vAO;
varying vec3  vN;
varying vec3  vCanopy;
varying vec3  vWorld;
varying vec3  vSun;
varying vec3  vColor;
varying float vFade;

void main() {
#ifdef TREE_BAKE
  vUv = uv;
  vLeaf = aLeaf;
  vAO = aAO;
  vN = normal;
  vCanopy = aCanopy;
  vWorld = position;
  vSun = vec3(0.0);
  vColor = vec3(1.0);
  vFade = 1.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
#else
  Tree t = decodeTree(iTree);
  float scale = uTreeH * t.size;
  vec3 local = position * scale;
  vec3 wp = t.pos + t.T * local.x + t.up * local.y + t.B * local.z;
  wp += treeWind(wp, t, aWind, scale);
  vUv = uv;
  vLeaf = aLeaf;
  vAO = aAO;
  vN = t.T * normal.x + t.up * normal.y + t.B * normal.z;
  vCanopy = t.T * aCanopy.x + t.up * aCanopy.y + t.B * aCanopy.z;
  vWorld = wp;
  // sun and cloud shadow at the tree (the same for all of its vertices)
  vec3 top = t.pos + t.up * scale * 0.7;
  vSun = sunIrradiance(top) * (1.0 - cloudShadow(top));
  vColor = aLeaf > 0.5 ? uLeafCol[t.species] * t.tint : uBarkCol;
  float d = distance(uViewPos, t.pos);
  vFade = 1.0 - smoothstep(uTreeRanges.x - uTreeRanges.w, uTreeRanges.x, d);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
#endif
}
`;

export const TREE_MESH_FRAGMENT = /* glsl */ `
uniform sampler2D uLeafTex;
uniform sampler2D uBarkTex;
uniform float uBakeMode;        // bake: 0 albedo + coverage, 1 view normal + flags + depth
uniform float uBakeSpecies;
uniform vec3  uBakeRight;       // the view's axes (model space) and sphere
uniform vec3  uBakeUp;
uniform vec3  uBakeDir;
uniform vec4  uBakeSphere;      // centre xyz, radius
varying vec2  vUv;
varying float vLeaf;
varying float vAO;
varying vec3  vN;
varying vec3  vCanopy;
varying vec3  vWorld;
varying vec3  vSun;
varying vec3  vColor;
varying float vFade;

void main() {
  bool leaf = vLeaf > 0.5;
  vec4 tex;
  if (leaf) {
    tex = texture2D(uLeafTex, vUv);
    // coverage-preserving cutout: the mips' averaged alpha would thin the
    // foliage out with distance
    vec2 sz = vUv * 1024.0;
    float lod = log2(max(max(length(dFdx(sz)), length(dFdy(sz))), 1.0));
    if (tex.a < mix(0.5, 0.18, sat(lod / 4.0))) discard;
  } else {
    tex = texture2D(uBarkTex, vUv);
  }
  vec3 fn = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  // foliage: mostly the crown's normal (one leafy volume), a little of the card's
  vec3 n = leaf ? normalize(mix(fn, normalize(vCanopy), 0.7)) : fn;
#ifdef TREE_BAKE
  if (uBakeMode < 0.5) {
    // final albedo (sRGB-encoded for 8-bit precision); the per-tree tint
    // multiplies it at draw time
    vec3 c = srgbToLinear(tex.rgb) * (leaf ? uLeafCol[int(uBakeSpecies + 0.5)] : uBarkCol);
    gl_FragColor = vec4(pow(c, vec3(1.0 / 2.2)), 1.0);
  } else {
    // normal in the view's frame (a hemisphere toward the viewer: blends
    // without folds), flags, and the depth toward the viewer in sphere radii
    vec3 nv = vec3(dot(n, uBakeRight), dot(n, uBakeUp), max(dot(n, uBakeDir), 0.0));
    nv = normalize(nv + vec3(0.0, 0.0, 1e-3));
    float depth = dot(vWorld - uBakeSphere.xyz, uBakeDir) / uBakeSphere.w;
    gl_FragColor = vec4(nv.xy * 0.5 + 0.5, (leaf ? 0.5 : 0.0) + sat(vAO) * 0.49, depth * 0.5 + 0.5);
  }
#else
  if (vFade < 0.999 && treeIgn(gl_FragCoord.xy) >= vFade) discard;
  vec3 albedo = srgbToLinear(tex.rgb) * vColor;
  vec3 v = normalize(cameraPosition - vWorld);
  vec3 sun = vSun * treeShadow(vWorld, uTreeH * 0.3);
  vec3 col = treeShade(albedo, n, v, vWorld, vAO, leaf ? 1.0 : 0.0, sun);
  gl_FragColor = vec4(col, 1.0);
#endif
}
`;

// -------------------------------------------------------------- impostor
// Hemi-octahedral views: frame (i, j) of an N x N grid looks along
// hemiOctDecode((i, j) / (N - 1)) (the upper hemisphere; views from below
// clamp to the horizon).
export const HEMI_OCT_GLSL = /* glsl */ `
vec2 hemiOctEncode(vec3 d) {
  d /= abs(d.x) + abs(d.y) + abs(d.z);
  return vec2(d.x + d.z, d.x - d.z) * 0.5 + 0.5;
}
vec3 hemiOctDecode(vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;
  vec2 xz = vec2(p.x + p.y, p.x - p.y) * 0.5;
  return normalize(vec3(xz.x, 1.0 - abs(xz.x) - abs(xz.y), xz.y));
}
void frameAxes(vec3 D, out vec3 right, out vec3 up) {
  right = abs(D.y) > 0.9999 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), D));
  up = cross(D, right);
}
`;

export const TREE_IMPOSTOR_VERTEX = /* glsl */ `
uniform highp sampler2D uPlaceTex;
uniform float uFrames;          // N (views per side)
attribute vec2  aCorner;        // billboard corner (-1 .. 1)
attribute float aIndex;         // candidate within the chunk (0 .. 63)
attribute vec4  iChunk;         // tile texel origin (xy), first candidate (z), mesh range (w, 0 = none)
varying vec2  vUv0, vUv1, vUv2;
varying vec3  vW;
varying vec4  vG01;             // grid coords of the three views (g0, g1) ...
varying vec4  vG2C;             // ... (g2) and the species' cell origin
varying vec3  vT, vUp, vB;
varying vec3  vWorld;
varying vec3  vSun;
varying vec3  vColor;
varying float vFade;
varying float vRad;

vec2 frameUV(vec2 f, vec3 P) {
  vec3 right, up;
  frameAxes(hemiOctDecode(f / (uFrames - 1.0)), right, up);
  return vec2(dot(P, right), dot(P, up)) * 0.5 + 0.5;
}

void main() {
  int k = int(iChunk.z + aIndex + 0.5);
  vec4 tx = texelFetch(uPlaceTex, ivec2(int(iChunk.x) + (k & 31), int(iChunk.y) + (k >> 5)), 0);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // culled unless placed below
  vUv0 = vUv1 = vUv2 = vec2(0.0);
  vW = vec3(0.0);
  vG01 = vG2C = vec4(0.0);
  vT = vUp = vB = vWorld = vSun = vColor = vec3(0.0);
  vFade = 0.0;
  vRad = 0.0;
  if (tx.w < 0.5) return;
  Tree t = decodeTree(tx);
  float d = distance(uViewPos, t.pos);
  float keep = treeKeep(d);
  float rank = (float(k) + 0.5) / 1024.0;
  float vis = (1.0 - smoothstep(keep * 0.8, keep, rank)) * (1.0 - smoothstep(uTreeRanges.z * 0.6, uTreeRanges.z, d));
  // inside the mesh range the full trees take over (dithered hand-over)
  float meshF = iChunk.w > 0.0 ? 1.0 - smoothstep(iChunk.w - uTreeRanges.w, iChunk.w, d) : 0.0;
  if (vis <= 0.0 || meshF >= 1.0) return;
  float scale = uTreeH * t.size * min(inversesqrt(keep), 1.5) * vis;
  vec4 sp = uSpecies[t.species];
  vec3 center = t.pos + t.up * (sp.x * scale);
  float rad = sp.y * scale;
  vec3 Z = normalize(cameraPosition - center);
  vec3 X = cross(t.up, Z);
  X = length(X) < 1e-4 ? t.T : normalize(X);
  vec3 Y = cross(Z, X);
  vec3 off = (X * aCorner.x + Y * aCorner.y) * rad;
  // (the fragments sit at their baked depth: crowns intersect as volumes)
  vec3 wp = center + off;
  float sway = (aCorner.y * 0.5 + 0.5);
  wp += treeWind(wp, t, sway, scale) * 0.6;

  // view direction in the tree's frame -> the three nearest baked views
  vec3 vl = vec3(dot(Z, t.T), dot(Z, t.up), dot(Z, t.B));
  vl.y = max(vl.y, 0.0);
  vl = normalize(vl + vec3(0.0, 1e-4, 0.0));
  vec2 g = hemiOctEncode(vl) * (uFrames - 1.0);
  vec2 g0 = min(floor(g), vec2(uFrames - 2.0));
  vec2 fr = g - g0;
  vec2 g2 = g0 + (fr.x > fr.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  vec2 g1 = g0 + 1.0;
  vW = fr.x > fr.y ? vec3(1.0 - fr.x, fr.y, fr.x - fr.y) : vec3(1.0 - fr.y, fr.x, fr.y - fr.x);
  // the billboard point in the tree frame, in sphere radii
  vec3 P = vec3(dot(off, t.T), dot(off, t.up), dot(off, t.B)) / rad;
  vec2 cellOrigin = vec2(float(t.species & 1), float(t.species >> 1)) * uFrames;
  float inv = 1.0 / (2.0 * uFrames);
  vUv0 = (cellOrigin + g0 + frameUV(g0, P)) * inv;
  vUv1 = (cellOrigin + g1 + frameUV(g1, P)) * inv;
  vUv2 = (cellOrigin + g2 + frameUV(g2, P)) * inv;
  vG01 = vec4(g0, g1);
  vG2C = vec4(g2, cellOrigin);
  vT = t.T; vUp = t.up; vB = t.B;
  vWorld = wp;
  vRad = rad;
#ifndef TREE_SHADOW
  vec3 top = t.pos + t.up * scale * 0.7;
  vSun = sunIrradiance(top) * (1.0 - cloudShadow(top));
#endif
  vColor = t.tint;
  vFade = 1.0 - meshF;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const TREE_IMPOSTOR_FRAGMENT = /* glsl */ `
uniform sampler2D uImpAlbedo;
uniform sampler2D uImpNormal;
uniform float uAtlasSize;
uniform float uFrames;
uniform mat4 projectionMatrix;
varying vec2  vUv0, vUv1, vUv2;
varying vec3  vW;
varying vec4  vG01;
varying vec4  vG2C;
varying vec3  vT, vUp, vB;
varying vec3  vWorld;
varying vec3  vSun;
varying vec3  vColor;
varying float vFade;
varying float vRad;

vec2 inFrame(vec2 uv, vec2 g) {
  float inv = 1.0 / (2.0 * uFrames);
  vec2 lo = (vG2C.zw + g) * inv, hi = lo + inv;
  vec2 m = vec2(1.5 / uAtlasSize);
  return clamp(uv, lo + m, hi - m);
}

// a baked view's normal (stored in its own frame) back in the tree frame
vec3 viewNormal(vec4 s, vec2 g) {
  vec3 right, up;
  vec3 D = hemiOctDecode(g / (uFrames - 1.0));
  frameAxes(D, right, up);
  vec2 xy = s.xy * 2.0 - 1.0;
  float z = sqrt(max(1.0 - dot(xy, xy), 0.0));
  return right * xy.x + up * xy.y + D * z;
}

void main() {
  if (vFade < 0.999 && treeIgn(gl_FragCoord.xy + 0.5) < 1.0 - vFade) discard;
  vec2 g0 = vG01.xy, g1 = vG01.zw, g2 = vG2C.xy;
  vec2 u0 = inFrame(vUv0, g0), u1 = inFrame(vUv1, g1), u2 = inFrame(vUv2, g2);
  vec4 a = texture2D(uImpAlbedo, u0) * vW.x + texture2D(uImpAlbedo, u1) * vW.y + texture2D(uImpAlbedo, u2) * vW.z;
  vec2 sz = vUv0 * uAtlasSize;
  float lod = log2(max(max(length(dFdx(sz)), length(dFdy(sz))), 1.0));
  if (a.a < mix(0.45, 0.2, sat(lod / 3.0))) discard;
  vec4 s0 = texture2D(uImpNormal, u0), s1 = texture2D(uImpNormal, u1), s2 = texture2D(uImpNormal, u2);
  // per-pixel depth: the crown's surface, not the card (neighbouring
  // crowns intersect as volumes: no flat cards cutting each other)
  float depth = (s0.a * vW.x + s1.a * vW.y + s2.a * vW.z) * 2.0 - 1.0;
  vec3 toEye = normalize(cameraPosition - vWorld);
  vec3 wpos = vWorld + toEye * (depth * vRad);
  vec4 clip = projectionMatrix * viewMatrix * vec4(wpos, 1.0);
  gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
#ifdef TREE_SHADOW
  gl_FragColor = vec4(0.0);
#else
  vec3 nl = normalize(viewNormal(s0, g0) * vW.x + viewNormal(s1, g1) * vW.y + viewNormal(s2, g2) * vW.z);
  vec3 n = normalize(vT * nl.x + vUp * nl.y + vB * nl.z);
  float fl = s0.b * vW.x + s1.b * vW.y + s2.b * vW.z;
  float leaf = step(0.5, fl);
  float ao = sat((fl - leaf * 0.5) / 0.49);
  vec3 albedo = srgbToLinear(a.rgb) * vColor;
  vec3 sun = vSun * treeShadow(wpos, uTreeH * 0.3);
  vec3 col = treeShade(albedo, n, toEye, wpos, ao, leaf, sun);
  gl_FragColor = vec4(col, 1.0);
#endif
}
`;
