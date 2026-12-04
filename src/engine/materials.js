import { PLANET_PAINT_GLSL, PLANET_PAINT_ALBEDO_GLSL, createPaintUniforms } from '../paint/planetPaintGLSL.js';
import * as THREE from 'three';
import { NOISE_UNIFORMS_GLSL, NOISE_FUNCTIONS_GLSL } from './noiseGLSL.js';
import {
  TOON_GLSL, ATMOSPHERE_GLSL, CLOUD_FIELD_GLSL, SURFACE_GLSL, CLIMATE_NOISE_GLSL,
} from './surfaceGLSL.js';
import { seedToOffset } from './presets.js';
import { createWeatherUniforms } from './weather.js';
import { createCloudV2Uniforms } from './cloudsV2.js';
import { createForestUniforms } from './forest/forestUniforms.js';
import { TREE_UNIFORMS_GLSL, TREE_COVER_GLSL, TREE_SHADOW_GLSL } from './forest/forestGLSL.js';

// ============================================================================
// Shared uniforms + the terrain chunk material. Terrain chunk materials are
// created per chunk but SHARE the uniform value objects, so a slider move
// updates every chunk in the same frame — and three's program cache means one
// compile total. Ocean, clouds, atmosphere and the starfield are screen-space
// passes in PlanetPipeline.js that read the same uniforms.
// ============================================================================

export function createSharedUniforms(p) {
  const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
  const off = seedToOffset(p.seed);
  return {
    ...createPaintUniforms(),
    uTime:          { value: 0 },
    uLoopBias:      { value: 0 },   // always 0: opaque loop bounds (see noiseGLSL)
    uSeedOffset:    { value: new THREE.Vector3(off[0], off[1], off[2]) },
    uRadius:        { value: p.radius },
    uHeightScale:   { value: p.heightScale },
    uSeaLevel:      { value: p.seaLevel },
    uNoiseScale:    { value: p.noiseScale },
    uPersistence:   { value: p.persistence },
    uLacunarity:    { value: p.lacunarity },
    uWarp:          { value: p.warp },
    uRidge:         { value: p.ridge },
    uMountainScale: { value: p.mountainScale },
    uCraters:       { value: p.craters },
    uCraterScale:   { value: p.craterScale },
    uContinents:    { value: p.continents },
    uErosion:       { value: p.erosion ?? 0 },
    // relief band above uRadius the LOD distances measure to (PlanetWorld)
    uLodBand:       { value: p.heightScale },
    uLodSpacing:    { value: new THREE.Vector3(0, 0, 0) },   // PlanetWorld.update

    uSunDir:        { value: new THREE.Vector3(0.5, 0.5, 0.5).normalize() },
    uSunIntensity:  { value: p.sunIntensity },
    uAmbient:       { value: p.ambient },
    uExposure:      { value: p.exposure },
    uToonEnabled:   { value: p.toonEnabled ? 1 : 0 },
    uToonBands:     { value: p.toonBands },
    uToonSoftness:  { value: p.toonSoftness },
    uBandSoftness:  { value: p.bandSoftness },
    uSnowLine:      { value: p.snowLine },
    uPolarCaps:     { value: p.polarCaps },

    uBiomeAmount:   { value: p.biomeAmount },
    uTempBias:      { value: p.tempBias },
    uMoistScale:    { value: p.moistureScale },
    uBioTundra:     { value: v3(p.bioTundra) },
    uBioSteppe:     { value: v3(p.bioSteppe) },
    uBioTaiga:      { value: v3(p.bioTaiga) },
    uBioShrub:      { value: v3(p.bioShrub) },
    uBioDesert:     { value: v3(p.bioDesert) },
    uBioSavanna:    { value: v3(p.bioSavanna) },
    uBioJungle:     { value: v3(p.bioJungle) },
    uBiomeVariety:  { value: p.biomeVariety ?? 0 },
    uNatural:       { value: p.biomeNatural ?? 0 },
    uRiverWidth:    { value: p.riverWidth ?? 1 },
    uBioRainforest: { value: v3(p.bioRainforest ?? p.colForest) },
    uBioRockDesert: { value: v3(p.bioRockDesert ?? p.bioDesert) },
    uBioSaltFlat:   { value: v3(p.bioSaltFlat ?? p.bioDesert) },
    uBioWetland:    { value: v3(p.bioWetland ?? p.colForest) },
    uBioAlpine:     { value: v3(p.bioAlpine ?? p.colGrass) },

    uColDeep:    { value: v3(p.colDeep) },
    uColShallow: { value: v3(p.colShallow) },
    uColSand:    { value: v3(p.colSand) },
    uColGrass:   { value: v3(p.colGrass) },
    uColForest:  { value: v3(p.colForest) },
    uColRock:    { value: v3(p.colRock) },
    uColSnow:    { value: v3(p.colSnow) },
    uColFoam:    { value: v3(p.colFoam) },

    // ocean (composite pass) — radii / absorption derived in Engine
    uSeaRadius:     { value: p.radius + p.seaLevel * p.heightScale },
    uWaterAbsorb:   { value: new THREE.Vector3(0.1, 0.02, 0.02) },
    uWaveSize:      { value: p.waveSize },
    uWaveHeight:    { value: p.waveHeight },
    uWaveSpeed:     { value: p.waveSpeed },
    uWaterSpec:     { value: p.waterSpec },
    uFoamWidth:     { value: p.foamWidth },
    uFoamAmount:    { value: p.foamAmount },
    uWhitecaps:     { value: p.whitecaps },
    uWaterEmissive: { value: p.waterEmissive },
    uCausticOn:     { value: p.waterEnabled && p.waterEmissive < 0.5 ? 1 : 0 },

    // clouds — weather cubemap + noise volume are baked by PlanetPipeline
    uWeatherMap:    { value: null },
    uWeatherMapNext:{ value: null },
    uWeatherBlend:  { value: 0 },
    uCloudNoise:   { value: null },
    uCloudErosion:  { value: null },
    uCloudCoverage: { value: p.cloudCoverage },
    uCloudSoftness: { value: p.cloudSoftness },
    uCloudDensity:  { value: p.cloudDensity },
    uCloudScale:    { value: p.cloudScale },
    uCloudDetail:   { value: p.cloudDetail },
    uCloudSpeed:    { value: p.cloudSpeed },
    uCloudColor:    { value: v3(p.cloudColor) },
    uCloudShadow:   { value: v3(p.cloudShadow) },
    uCloudBottom:   { value: p.radius * 1.01 },
    uCloudTop:      { value: p.radius * 1.02 },
    uCloudRotation: { value: 0 },
    uCloudRotCS:    { value: new THREE.Vector2(1, 0) },
    uCloudShadowStr:{ value: p.cloudsEnabled ? p.cloudShadowStrength : 0 },
    uCloudShapeFreq:  { value: 0.02 },   // world-space, set per frame by Engine
    uCloudDetailFreq: { value: 0.1 },
    uCloudCellFreq:   { value: 0.01 },
    uCloudWind:       { value: new THREE.Vector3() },
    uCloudTowering:   { value: p.cloudTowering },
    uCloudShear:      { value: 0 },      // derived per frame (shell thickness)
    uCloudSilver:     { value: p.cloudSilverLining },
    // clouds V2 (cloudModel 'v2') — volumes baked by PlanetPipeline,
    // the rest derived per frame (cloudsV2.applyCloudV2Uniforms)
    ...createCloudV2Uniforms(),

    // weather systems, rain, lightning — packed per frame by PlanetWeather
    ...createWeatherUniforms(p),

    // trees — set from the tree params by PlanetForest.configure
    ...createForestUniforms(),

    // atmosphere — physical coefficients derived in Engine._syncAtmosphere
    uTransmittanceLUT: { value: null },
    uAtmoOn:        { value: 1 },
    uAtmoGround:    { value: p.radius },
    uAtmoTop:       { value: p.radius * 1.05 },
    uAtmoRayleigh:  { value: new THREE.Vector3() },
    uAtmoMie:       { value: 0 },
    uAtmoOzone:     { value: new THREE.Vector3() },
    uAtmoHR:        { value: 1 },
    uAtmoHM:        { value: 1 },
    uSkyTint:       { value: new THREE.Vector3(0.4, 0.6, 1.0) },
    uAtmoColor:     { value: v3(p.atmoColor) },
    uAtmoStrength:  { value: p.atmoStrength },

    // gas giant surface + rings
    uGasBandCount:  { value: p.gasBandCount },
    uGasContrast:   { value: p.gasContrast },
    uGasBandWarp:   { value: p.gasBandWarp },
    uGasTurb:       { value: p.gasWarp },
    uGasScale:      { value: p.gasScale },
    uGasFlow:       { value: p.gasFlowSpeed },
    uGasPolarHaze:  { value: p.gasPolarHaze },
    uGasStorms:     { value: p.gasStormsEnabled ? p.gasStorms : 0 },
    uGasStormScale: { value: p.gasStormScale },
    uGasGreatSpot:  { value: p.gasStormsEnabled ? p.gasGreatSpot : 0 },
    uGasLimb:       { value: p.gasLimb },
    uGasZone:       { value: v3(p.gasColorZone) },
    uGasBelt:       { value: v3(p.gasColorBelt) },
    uGasAccent:     { value: v3(p.gasColorAccent) },
    uGasStorm:      { value: v3(p.gasColorStorm) },
    uGasPolar:      { value: v3(p.gasColorPolar) },
    uGasRingOn:     { value: p.gasRingsEnabled ? 1 : 0 },
    uGasRingInner:  { value: p.gasRingInner },
    uGasRingOuter:  { value: p.gasRingOuter },
    uGasRingOpacity:{ value: p.gasRingOpacity },
    uGasRingColor:  { value: v3(p.gasRingColor) },
    uGasAxis:       { value: new THREE.Vector3(0, 1, 0) },   // set by Engine (tilt)
    uGasJets:       { value: null },                         // GasJetTable (gas.js)

    // star mode — surface (star.js) + halo (composite pass)
    uStarTemp:       { value: p.starTemperature },
    uStarTint:       { value: v3(p.starTint) },
    uStarBright:     { value: p.starBrightness },
    uStarScale:      { value: p.starNoiseScale },
    uStarWarp:       { value: p.starTurbulence },
    uStarGranules:   { value: p.starGranules },
    uStarFlow:       { value: p.starFlowSpeed },
    uStarFaculae:    { value: p.starFaculae },
    uStarSpots:      { value: p.starSpotsEnabled ? p.starSpots : 0 },
    uStarSpotScale:  { value: p.starSpotScale },
    uStarLimb:       { value: p.starLimbDarken },
    uStarPulseAmt:   { value: p.starPulseAmount },
    uStarPulseSpeed: { value: p.starPulseSpeed },
    uStarCoronaOn:   { value: p.starCoronaEnabled ? 1 : 0 },
    uStarCoronaCol:  { value: v3(p.starCoronaColor) },
    uStarCoronaSize: { value: p.starCoronaSize },
    uStarCoronaStr:  { value: p.starCoronaStrength },
    uStarFlares:     { value: p.starFlares },
    uStarProm:       { value: p.starProminences },
    uStarChromo:     { value: v3(p.starChromoColor) },
  };
}

// Maps flat param keys -> uniform names (scalar or vec3-from-array).
export const UNIFORM_MAP = {
  radius: 'uRadius', heightScale: 'uHeightScale', seaLevel: 'uSeaLevel',
  noiseScale: 'uNoiseScale', persistence: 'uPersistence', lacunarity: 'uLacunarity',
  warp: 'uWarp', ridge: 'uRidge', mountainScale: 'uMountainScale',
  craters: 'uCraters', craterScale: 'uCraterScale', continents: 'uContinents',
  erosion: 'uErosion',
  sunIntensity: 'uSunIntensity', ambient: 'uAmbient', exposure: 'uExposure',
  toonBands: 'uToonBands', toonSoftness: 'uToonSoftness', bandSoftness: 'uBandSoftness',
  snowLine: 'uSnowLine', polarCaps: 'uPolarCaps',
  biomeAmount: 'uBiomeAmount', tempBias: 'uTempBias', moistureScale: 'uMoistScale',
  bioTundra: 'uBioTundra', bioSteppe: 'uBioSteppe', bioTaiga: 'uBioTaiga',
  bioShrub: 'uBioShrub', bioDesert: 'uBioDesert', bioSavanna: 'uBioSavanna',
  bioJungle: 'uBioJungle', biomeVariety: 'uBiomeVariety', biomeNatural: 'uNatural', riverWidth: 'uRiverWidth',
  bioRainforest: 'uBioRainforest', bioRockDesert: 'uBioRockDesert', bioSaltFlat: 'uBioSaltFlat',
  bioWetland: 'uBioWetland', bioAlpine: 'uBioAlpine',
  colDeep: 'uColDeep', colShallow: 'uColShallow', colSand: 'uColSand',
  colGrass: 'uColGrass', colForest: 'uColForest', colRock: 'uColRock',
  colSnow: 'uColSnow', colFoam: 'uColFoam',
  waveSize: 'uWaveSize', waveHeight: 'uWaveHeight', waveSpeed: 'uWaveSpeed',
  waterSpec: 'uWaterSpec', foamWidth: 'uFoamWidth', foamAmount: 'uFoamAmount',
  whitecaps: 'uWhitecaps', waterEmissive: 'uWaterEmissive',
  cloudCoverage: 'uCloudCoverage', cloudSoftness: 'uCloudSoftness',
  cloudDensity: 'uCloudDensity', cloudScale: 'uCloudScale',
  cloudDetail: 'uCloudDetail', cloudSpeed: 'uCloudSpeed',
  cloudColor: 'uCloudColor', cloudShadow: 'uCloudShadow',
  cloudTowering: 'uCloudTowering', cloudSilverLining: 'uCloudSilver', rainColor: 'uRainColor',
  // cloudShadowStrength is gated by cloudsEnabled — handled in Engine.setParam
  atmoColor: 'uAtmoColor', atmoStrength: 'uAtmoStrength',
  // gas giant (mode toggles visibility; gasStorms / gasGreatSpot are gated
  // by gasStormsEnabled, gasTilt / rings / gasAtmo* — Engine.setParam)
  gasBandCount: 'uGasBandCount', gasContrast: 'uGasContrast', gasBandWarp: 'uGasBandWarp',
  gasWarp: 'uGasTurb', gasScale: 'uGasScale', gasFlowSpeed: 'uGasFlow',
  gasPolarHaze: 'uGasPolarHaze', gasStormScale: 'uGasStormScale', gasLimb: 'uGasLimb',
  gasColorZone: 'uGasZone', gasColorBelt: 'uGasBelt', gasColorAccent: 'uGasAccent',
  gasColorStorm: 'uGasStorm', gasColorPolar: 'uGasPolar',
  gasRingInner: 'uGasRingInner', gasRingOuter: 'uGasRingOuter',
  gasRingOpacity: 'uGasRingOpacity', gasRingColor: 'uGasRingColor',
  // star mode (starSpots is gated by starSpotsEnabled — Engine.setParam)
  starTemperature: 'uStarTemp', starTint: 'uStarTint', starBrightness: 'uStarBright',
  starNoiseScale: 'uStarScale', starTurbulence: 'uStarWarp', starGranules: 'uStarGranules',
  starFlowSpeed: 'uStarFlow', starFaculae: 'uStarFaculae',
  starSpotScale: 'uStarSpotScale', starLimbDarken: 'uStarLimb',
  starPulseAmount: 'uStarPulseAmt', starPulseSpeed: 'uStarPulseSpeed',
  starCoronaColor: 'uStarCoronaCol', starCoronaSize: 'uStarCoronaSize',
  starCoronaStrength: 'uStarCoronaStr', starFlares: 'uStarFlares',
  starProminences: 'uStarProm', starChromoColor: 'uStarChromo',
};

// ---------------------------------------------------------------------------
// Terrain — writes LINEAR HDR radiance into the pipeline's scene target; the
// composite pass adds ocean, clouds, atmosphere and tone mapping on top.
// ---------------------------------------------------------------------------

const TERRAIN_VERTEX = /* glsl */ `
#define OCT_LOD
${NOISE_UNIFORMS_GLSL}
${NOISE_FUNCTIONS_GLSL}
${CLIMATE_NOISE_GLSL}
${PLANET_PAINT_GLSL}

uniform float uGridRes;   // quads per chunk side
uniform float uLodBand;   // relief band above uRadius the LOD distances measure to
uniform vec3  uLodSpacing; // expected vertex spacing: x per unit of distance, y min, z max

attribute float aSkirt;
// per chunk (instanced, see PlanetWorld)
attribute vec4 iNode;     // face-UV origin (xy), size (z), cube face (w)
attribute vec3 iMorph;    // geomorph start / end distance, skirt depth

const vec3 FACE_O[6] = vec3[6](vec3(-1.0, -1.0, 1.0), vec3(1.0, -1.0, -1.0), vec3(1.0, -1.0, 1.0),
                               vec3(-1.0, -1.0, -1.0), vec3(-1.0, 1.0, 1.0), vec3(-1.0, -1.0, -1.0));
const vec3 FACE_U[6] = vec3[6](vec3(2.0, 0.0, 0.0), vec3(-2.0, 0.0, 0.0), vec3(0.0, 0.0, -2.0),
                               vec3(0.0, 0.0, 2.0), vec3(2.0, 0.0, 0.0), vec3(2.0, 0.0, 0.0));
const vec3 FACE_V[6] = vec3[6](vec3(0.0, 2.0, 0.0), vec3(0.0, 2.0, 0.0), vec3(0.0, 2.0, 0.0),
                               vec3(0.0, 2.0, 0.0), vec3(0.0, 0.0, -2.0), vec3(0.0, 0.0, 2.0));

vec3 faceDir(int f, vec2 uv) {
  return normalize(FACE_O[f] + uv.x * FACE_U[f] + uv.y * FACE_V[f]);
}

// camera distance to the relief band [R, R + uLodBand] along direction d
// (PlanetWorld._capDistance bounds it from below for a whole node)
float lodDistance(vec3 d) {
  float rr = clamp(dot(cameraPosition, d), uRadius, uRadius + uLodBand);
  return distance(cameraPosition, d * rr);
}

varying vec3 vDir;
varying vec3 vWorldPos;
#ifdef ANALYTIC_TERRAIN_DEPTH
varying float vSkirt;
#endif
#ifdef WARP_VARYING
varying vec3 vWarp;               // warp displacement pw - p
varying vec3 vJw0, vJw1, vJw2;    // its Jacobian (JwT columns)
varying vec3 vQJ;                 // q * JwT, q = dir * uNoiseScale
#endif
#ifdef LOW_VARYING
varying vec4 vCont;               // HeightLow.cont
varying vec4 vBelt;               // HeightLow.belt
varying vec3 vLowGp;              // x: cont grad . (pw - seed), y: belt grad . (pw - seed), z: cLow2
varying vec4 vClim;               // jitterNoise, moistNoise, their grad . dir
varying vec3 vJitG, vMoistG;      // their gradients
#endif

void main() {
  int face = int(iNode.w + 0.5);
  // geomorph: over the last part of this chunk's range the odd grid vertices
  // slide onto the parent grid (toward the lower even neighbour, along the
  // same diagonal as the parent's quads), so the chunk has become its parent
  // by the time they swap. k from the vertex's own distance: continuous
  // across chunks.
  vec2 grid = floor(position.xy * uGridRes + 0.5);
  float dv = lodDistance(faceDir(face, iNode.xy + grid / uGridRes * iNode.z));
  float morph = clamp((dv - iMorph.x) / max(iMorph.y - iMorph.x, 1e-3), 0.0, 1.0);
  grid -= fract(grid * 0.5) * 2.0 * morph;
  vec3 dir = faceDir(face, iNode.xy + grid / uGridRes * iNode.z);
  gOctSpacing = clamp(lodDistance(dir) * uLodSpacing.x, uLodSpacing.y, uLodSpacing.z);
#ifdef WARP_VARYING
  mat3 JwT;
  vec3 pw = warpDomain(dir, JwT);
  vec3 g;
  float cl, mt;
  vec3 q = dir * uNoiseScale;
  vWarp = pw - (q + uSeedOffset);
  vJw0 = JwT[0]; vJw1 = JwT[1]; vJw2 = JwT[2];
  vQJ = q * JwT;
#ifdef LOW_VARYING
  // the height continues from the same low octaves (identical sums: the
  // vertex position is bit-for-bit heightField's)
  HeightLow L = heightLow(pw);
  vec3 pws = q + vWarp;           // pw - seed (seed-free for precision)
  vCont = L.cont;
  vBelt = L.belt;
  vLowGp = vec3(dot(L.cont.yzw, pws), dot(L.belt.yzw, pws) * 0.55, L.cLow2);
  vec4 jn = jitterNoiseD(dir), mn = moistNoiseD(dir);
  vClim = vec4(jn.x, mn.x, dot(jn.yzw, dir), dot(mn.yzw, dir));
  vJitG = jn.yzw;
  vMoistG = mn.yzw;
  float clr;
  vec4 C = continentFbmFrom(pw, L, clr);
  float h = heightFromContinents(dir, pw, JwT, C, clr, true, L.belt, g, cl, mt) * uHeightScale;
#else
  float h = heightFieldWarped(dir, pw, JwT, g, cl, mt) * uHeightScale;
#endif
#else
  float h = terrainHeight(dir);
#endif
  vec3 wp = dir * (uRadius + h + paintHeight(dir) - aSkirt * iMorph.z);
  vDir = dir;
  vWorldPos = wp;
#ifdef ANALYTIC_TERRAIN_DEPTH
  vSkirt = aSkirt * iMorph.z;
#endif
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const TERRAIN_FRAGMENT = /* glsl */ `
precision highp float;

${NOISE_UNIFORMS_GLSL}
${NOISE_FUNCTIONS_GLSL}
${TOON_GLSL}
${ATMOSPHERE_GLSL}
${CLOUD_FIELD_GLSL}
varying vec3 vDir;
varying vec3 vWorldPos;
// rock strata / waterline height: the interpolated vertex radius (smooth at
// the pixel scale, unlike the analytic height's float noise)
#define STRATA_H(h) ((length(vWorldPos) - uRadius) / uHeightScale)
${SURFACE_GLSL}
${PLANET_PAINT_GLSL}
${PLANET_PAINT_ALBEDO_GLSL}
${TREE_UNIFORMS_GLSL}
${TREE_COVER_GLSL}
${TREE_SHADOW_GLSL}

#ifdef ANALYTIC_TERRAIN_DEPTH
uniform mat4 projectionMatrix;
varying float vSkirt;
#endif
#ifdef WARP_VARYING
varying vec3 vWarp;               // warp displacement pw - p
varying vec3 vJw0, vJw1, vJw2;    // its Jacobian (JwT columns)
varying vec3 vQJ;                 // q * JwT, q = dir * uNoiseScale
#endif
#ifdef LOW_VARYING
varying vec4 vCont;               // HeightLow.cont
varying vec4 vBelt;               // HeightLow.belt
varying vec3 vLowGp;              // x: cont grad . (pw - seed), y: belt grad . (pw - seed), z: cLow2
varying vec4 vClim;               // jitterNoise, moistNoise, their grad . dir
varying vec3 vJitG, vMoistG;      // their gradients
#endif
uniform float uWaterSpec;

// Fresh water lying on the ground (rivers): what shows through it, the sky
// it mirrors and the sun's glint, like the sea's. bed: the water's own
// colour, lit; n: the ground's normal (level across a river bed).
vec3 freshWater(vec3 bed, vec3 n, vec3 up, vec3 wp, float fp, float depth, vec3 sun, vec3 sky) {
  vec3 V = normalize(cameraPosition - wp);
  // ripples a few metres long, drifting; they fold into roughness from afar
  float s = max(uMetre * 9.0, 1e-6);
  float near = 1.0 - smoothstep(0.15, 0.6, fp / s);
  vec3 q = wp / s;
  float t = uTime * 0.6;
  vec3 rp = vec3(gnoise(q + vec3(t, 0.0, t * 0.7)), gnoise(q * 1.7 + vec3(3.1, t * 0.8, 0.0)), gnoise(q * 0.6 - vec3(0.0, t * 0.5, 7.3)));
  vec3 nw = normalize(mix(up, n, 0.6) + (rp - up * dot(rp, up)) * 0.05 * near);
  float rough = mix(0.34, 0.12, near);
  float NoV = max(dot(nw, V), 1e-3);
  vec3 L = uSunDir;
  vec3 H = normalize(L + V);
  float NoL = max(dot(nw, L), 0.0), NoH = max(dot(nw, H), 0.0), VoH = max(dot(V, H), 0.0);
  float a2 = rough * rough;
  float dd = NoH * NoH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float k = rough * 0.5;
  float G = NoL / (NoL * (1.0 - k) + k) * NoV / (NoV * (1.0 - k) + k);
  float Fh = 0.02 + 0.98 * pow(1.0 - VoH, 5.0);
  vec3 spec = sun * (D * G * Fh / (4.0 * NoV)) * uWaterSpec * step(0.0, dot(up, L));
  float Fv = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
  float upR = max(dot(reflect(-V, nw), up), 0.0);
  vec3 skyRefl = sky / PI * (1.0 + 2.5 * pow(1.0 - upR, 4.0));
  return bed * (1.0 - Fv) + skyRefl * Fv + spec;
}

void main() {
  vec3 dir = normalize(vDir);

  // exact normal from the analytic height gradient (one evaluation)
  vec3 grad;
  float cLow, mtn;
#ifdef WARP_VARYING
  // The domain warp is smooth at the vertex spacing: interpolated from the
  // vertices instead of 6 noise evaluations per pixel. Linear interpolation
  // and the average of the vertices' first-order Taylor expansions err by
  // the same second-order term with opposite signs, so their mean is exact
  // to third order. Interpolated in seed-free coordinates (the seed offset
  // is up to 256) to keep float precision.
  mat3 JwT = mat3(vJw0, vJw1, vJw2);
  vec3 q = dir * uNoiseScale;
  vec3 warp = vWarp + 0.5 * ((q * JwT - q) - (vQJ - vDir * uNoiseScale));
  vec3 pw = q + uSeedOffset + warp;
#ifdef LOW_VARYING
  // same second-order-corrected interpolation for the smooth low octaves
  vec3 pws = q + warp;
  HeightLow L;
  L.cont = vec4(vCont.x + 0.5 * (dot(vCont.yzw, pws) - vLowGp.x), vCont.yzw);
  L.belt = vec4(vBelt.x + 0.5 * (dot(vBelt.yzw, pws) * 0.55 - vLowGp.y), vBelt.yzw);
  L.cLow2 = vLowGp.z;
  float cl;
  vec4 C = continentFbmFrom(pw, L, cl);
  float h = heightFromContinents(dir, pw, JwT, C, cl, true, L.belt, grad, cLow, mtn);
#else
  float h = heightFieldWarped(dir, pw, JwT, grad, cLow, mtn);
#endif
#else
  float h = heightField(dir, grad, cLow, mtn);
#endif
  float r = uRadius + h * uHeightScale + paintHeight(dir);
#ifdef ANALYTIC_TERRAIN_DEPTH
  // The ocean is an analytic sphere while a triangle lies below its vertex
  // radii. At shallow physical relief, this chord error exposes triangular
  // ocean patches through land. Reuse the height already evaluated here to
  // fit depth along this pixel's ray; retain skirts and raster coverage.
  // Stable near root: avoid subtracting nearly equal distance and radius.
  gl_FragDepthEXT = gl_FragCoord.z;
  vec3 depthRay = normalize(vWorldPos - cameraPosition);
  float depthRadius = max(r - vSkirt, 1e-3);
  float depthB = dot(cameraPosition, depthRay);
  vec3 perpendicular = cameraPosition - depthB * depthRay;
  float discriminant = depthRadius * depthRadius - dot(perpendicular, perpendicular);
  float eyeRadius = length(cameraPosition);
  float rootDenominator = -depthB + sqrt(max(discriminant, 0.0));
  if (discriminant > 0.0 && rootDenominator > 1e-5) {
    float depthT = (eyeRadius - depthRadius) * (eyeRadius + depthRadius) / rootDenominator;
    if (depthT > 0.0) {
      vec4 depthClip = projectionMatrix * viewMatrix * vec4(cameraPosition + depthRay * depthT, 1.0);
      gl_FragDepthEXT = clamp(0.5 * depthClip.z / depthClip.w + 0.5, 0.0, 1.0);
    }
  }
#endif
  vec3 finalGrad = grad * uHeightScale + paintGradient(dir);
  h += paintHeight(dir) / max(uHeightScale, 1e-6);
  vec3 gt = finalGrad - dir * dot(finalGrad, dir);
  vec3 n = normalize(dir - gt / r);
  float slope = 1.0 - clamp(dot(n, dir), 0.0, 1.0);
  float fp = max(length(dFdx(vWorldPos)), length(dFdy(vWorldPos)));

  // to-scale procedural detail: octaves fade with the pixel footprint
  vec3 dSlope, dCrag;
  float det = surfaceDetail(vWorldPos, fp, dSlope, dCrag);

  float rock, snow, ledge;
  // height change per pixel (relief units), at most the footprint along the
  // slope (surfaceAlbedoL refines it)
  float zw = fp * sqrt(slope * (2.0 - slope)) / uHeightScale;
  vec4 treeSp = vec4(1.0, 0.0, 0.0, 0.0);
  float treeDry, treeCold;
  float cover = 0.0;
#ifdef LOW_VARYING
  // climate noises: same corrected interpolation, in dir space
  float jitN = vClim.x + 0.5 * (dot(vJitG, dir) - vClim.z);
  float moistN = vClim.y + 0.5 * (dot(vMoistG, dir) - vClim.w);
  vec3 albedo = surfaceAlbedoL(dir, h, slope, cLow, mtn, det, true, jitN, moistN, zw, rock, snow, ledge);
  // (an if: the cover costs noise lookups only where trees can grow)
  if (uTreeDensity > 0.0 && h > uSeaLevel) cover = treeCoverN(dir, h, slope, cLow, mtn, true, jitN, moistN, treeSp, treeDry, treeCold);
#else
  vec3 albedo = surfaceAlbedoL(dir, h, slope, cLow, mtn, det, false, 0.0, 0.0, zw, rock, snow, ledge);
  if (uTreeDensity > 0.0 && h > uSeaLevel) cover = treeCover(dir, h, slope, cLow, mtn, treeSp, treeDry, treeCold);
#endif
  // open water on the ground (rivers): no trees, gullies or bumps in it
  vec2 fresh = gSurfWater;
  cover *= 1.0 - fresh.x;
  albedo = forestFloor(albedo, cover, treeSp, distance(vWorldPos, cameraPosition));

  // drainage gullies: shading normal + albedo (above the sea, not under
  // deep snow)
  // (an if, not ?: — HLSL evaluates both sides of a select)
  vec4 gully = vec4(0.0);
  if (h > uSeaLevel && snow < 0.95) gully = erosionGullies(vWorldPos, n, gt / r, fp, det) * (1.0 - snow) * (1.0 - fresh.x);
  n = normalize(n - gully.yzw);
  albedo = gullyTone(albedo, gully.x, snow, rock, det);
  albedo = paintedAlbedo(dir, albedo, rock, snow);
  // strata ledges on rock faces: hard beds stand proud (lit tops, shadowed
  // undercuts), soft ones recede; tilts the normal along the up direction
  n = normalize(n - (dir - n * dot(dir, n)) * ledge);

  // detail bump: creased crags on bare rock, soft rolling ground under
  // vegetation, smooth snow
  // (cliff faces: subdued, so the bedding ledges read through the crags)
  float bump = h < uSeaLevel ? 0.12 : mix(0.16, mix(0.42, 0.2, smoothstep(0.18, 0.4, slope)), rock) * (1.0 - snow * 0.7);
  vec3 dsl = mix(dSlope, dCrag, rock);
  vec3 ds = dsl - n * dot(dsl, n);
  vec3 nd = normalize(n - ds * bump);

  // sun: atmospheric transmittance (reddens at the terminator, planet
  // shadow on the night side), cloud shadows; sky light from above
  float rainHere;
  vec3 sun = sunIrradiance(vWorldPos) * (1.0 - cloudShadowRain(vWorldPos, rainHere));
  // the trees' shadows (above the sea)
  if (h > uSeaLevel) sun *= treeShadow(vWorldPos, 0.0);
  // ground soaked under rain: darker (water fills the pores); snow and
  // the seabed stay as they are
  albedo *= 1.0 - smoothstep(0.03, 0.45, rainHere) * 0.42 * (1.0 - snow) * step(uSeaLevel, h);
  float ndl = max(dot(nd, uSunDir), 0.0) * smoothstep(-0.05, 0.12, dot(n, uSunDir) + 0.1);
  float diff = toonShade(ndl);
  // shallow seabed: caustics add to the direct sunlight
  if (h < uSeaLevel) diff *= 1.0 + seabedCaustics(vWorldPos, fp, (uSeaLevel - h) * uHeightScale);
  vec3 sky = skyIrradiance(vWorldPos, nd);
  vec3 col = albedo * (sun * diff + sky) / PI;
  if (fresh.x > 0.0) col = mix(col, freshWater(col, n, dir, vWorldPos, fp, fresh.y, sun, sky), fresh.x);

  gl_FragColor = vec4(col, 1.0);
}
`;

// lowVarying: also interpolate the low continent octaves + belt noise. Only
// for chunks fine enough (quadtree level >= 2) that their vertex spacing
// resolves those octaves; coarse chunks evaluate them per pixel.
// Draws instanced chunks of a gridRes x gridRes grid (PlanetWorld).
/** Source uniforms of an identity graph must not overwrite procedural controls. */
export function createTerrainUniforms(shared, program) {
  const result = { ...shared, ...program?.uniforms };
  if (program?.identityParams) {
    for (const key of ['noiseScale', 'persistence', 'lacunarity', 'warp', 'ridge', 'mountainScale', 'craters', 'craterScale', 'continents']) {
      const name = UNIFORM_MAP[key];
      if (name && key in program.identityParams) result[name] = { value: program.identityParams[key] };
    }
  }
  return result;
}

export function createTerrainMaterial(shared, octaves, lowVarying = false, gridRes = 32, graphProgram = null, analyticTerrainDepth = false) {
  const defines = { OCTAVES: octaves };
  if (analyticTerrainDepth) defines.ANALYTIC_TERRAIN_DEPTH = 1;
  if (!graphProgram) defines.WARP_VARYING = 1;
  if (lowVarying && !graphProgram) defines.LOW_VARYING = 1;
  return new THREE.ShaderMaterial({
    name: lowVarying ? 'pp.terrain.lowVarying' : 'pp.terrain',
    uniforms: { ...shared, ...graphProgram?.uniforms, uGridRes: { value: gridRes } },
    defines,
    extensions: { fragDepth: analyticTerrainDepth },
    vertexShader: graphProgram ? TERRAIN_VERTEX.replace(NOISE_FUNCTIONS_GLSL, graphProgram.glsl) : TERRAIN_VERTEX,
    fragmentShader: graphProgram ? TERRAIN_FRAGMENT.replace(NOISE_FUNCTIONS_GLSL, graphProgram.glsl) : TERRAIN_FRAGMENT,
    side: THREE.FrontSide,
  });
}
