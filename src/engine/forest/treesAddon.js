import { PlanetForest, prepareForestAssets } from './PlanetForest.js';

// ============================================================================
// The "trees" addon (see ../addons.js): forest rendering, fetched on demand.
//
//   prepare()                                 builds the shared tree models
//                                             and textures (sliced, async)
//   createForest(scene, uniforms, sampler)    a PlanetForest for one planet
// ============================================================================

export const TreesAddon = Object.freeze({
  name: 'trees',
  prepare: prepareForestAssets,
  createForest: (scene, uniforms, surfaceRadius) => new PlanetForest(scene, uniforms, surfaceRadius),
});
