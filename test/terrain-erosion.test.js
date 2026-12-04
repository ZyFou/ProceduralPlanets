import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { Planet, DEFAULT_PARAMS, PLANET_PRESETS } from '../src/lib/index.js';
import { PlanetHeightSampler } from '../src/engine/PlanetHeightSampler.js';
import { seedToOffset } from '../src/engine/presets.js';

const seed = seedToOffset(DEFAULT_PARAMS.seed);
const uniforms = { uSeedOffset: { value: new THREE.Vector3(...seed) } };
const dirs = [];
for (let i = 0; i < 6000; i++) {
  const z = 1 - (2 * (i + 0.5)) / 6000, r = Math.sqrt(1 - z * z), a = i * 2.399963;
  dirs.push([Math.cos(a) * r, z, Math.sin(a) * r]);
}
const heights = (params) => {
  const s = new PlanetHeightSampler(params, uniforms);
  return dirs.map((d) => s.height01(...d)).sort((a, b) => a - b);
};

describe('erosion', () => {
  it('only shades: the heights (CPU mirror) do not depend on it', () => {
    const plain = heights({ ...DEFAULT_PARAMS, erosion: 0 });
    const eroded = heights({ ...DEFAULT_PARAMS, erosion: 1 });
    expect(eroded).toEqual(plain);
  });

  it('is a live uniform', () => {
    const planet = new Planet({ preset: 'terran' });
    planet.set('erosion', 0.8);
    expect(planet.uniforms.uErosion.value).toBe(0.8);
    planet.dispose();
  });
});

describe('ridges', () => {
  it('keep the continents and the high ranges', () => {
    const h = heights(DEFAULT_PARAMS);
    const land = h.filter((v) => v > DEFAULT_PARAMS.seaLevel).length / h.length;
    expect(land).toBeGreaterThan(0.3);
    expect(h[Math.floor(h.length * 0.99)]).toBeGreaterThan(0.7);
  });
});

describe('regional biomes', () => {
  it('maps every new colour and the variety to uniforms', () => {
    const planet = new Planet({ preset: 'terran' });
    planet.set({ biomeVariety: 0.3, bioSaltFlat: '#ffffff' });
    expect(planet.uniforms.uBiomeVariety.value).toBe(0.3);
    expect(planet.uniforms.uBioSaltFlat.value.toArray()).toEqual([1, 1, 1]);
    for (const k of ['uBioRainforest', 'uBioRockDesert', 'uBioWetland', 'uBioAlpine']) expect(planet.uniforms[k].value.isVector3).toBe(true);
    planet.dispose();
  });

  it('gives every stylized preset with its own palette its own regional colours', () => {
    for (const [name, preset] of Object.entries(PLANET_PRESETS)) {
      const patch = preset.patch;
      if (!('bioJungle' in patch || 'bioTaiga' in patch || 'bioTundra' in patch)) continue;
      for (const k of ['bioRainforest', 'bioRockDesert', 'bioSaltFlat', 'bioWetland', 'bioAlpine']) expect(patch[k], `${name}.${k}`).toBeDefined();
    }
  });
});

describe('shore map key', () => {
  it('changes with the terrain shape only', () => {
    const planet = new Planet({ preset: 'terran' });
    const key = planet._prepareFrame({ impostor: true }).terrainKey;
    planet.set({ sunAzimuth: 10, cloudCoverage: 0.9, heightScale: 120, seaLevel: 0.5 });
    expect(planet._prepareFrame({ impostor: true }).terrainKey).toBe(key);
    planet.set('ridge', 0.9);
    expect(planet._prepareFrame({ impostor: true }).terrainKey).not.toBe(key);
    planet.dispose();
  });
});
