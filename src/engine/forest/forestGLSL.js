// ============================================================================
// Forest shaders, terrain share (core). The render shaders of the trees
// addon are in forestRenderGLSL.js. See PlanetForest.js for the pipeline:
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
#ifdef PP_SIM_TERRAIN
  line = (simSeaTemp(dir) + 9.0) / simLapse() * (uSnowLine / 0.62);   // (see surfaceAlbedoL)
#endif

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
  float ground = 1.0;
#ifdef PP_SIM_TERRAIN
  // no tree stands in a river (the river at the last heightField() point)
  ground = smoothstep(0.0, 0.05, gSimRiver.x - gSimRiver.y);
#endif
  return sat(max(cover * shore, beachPalm) * uTreeDensity) * ground;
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

