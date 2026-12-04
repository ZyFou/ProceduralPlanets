// ============================================================================
// procedural-planets — public API.
//
//   Planet          a procedural terrestrial planet, gas giant or star
//                   (THREE.Object3D: add it to your scene, move it around)
//   PlanetRenderer  draws the Planets of a scene with your WebGLRenderer,
//                   composited over (and depth-tested against) your frame
//   PlanetViewer    a self-contained canvas + camera + controls viewer
//   bakePlanet      a static, cheap THREE.Group with baked textures
//   PlanetPass      EffectComposer pass wrapping PlanetRenderer
//   PlanetWeather   planet.weather: regional, timed storms / hurricanes /
//                   rain / clear skies and lightning
//   simulatePlanet  plate tectonics + erosion + climate, baked into maps a
//                   Planet draws (terrain mode 'simulated')
//   addons          optional features fetched on demand (loadAddon,
//                   registerAddon, ...): see engine/addons.js
// ============================================================================

export {
  Planet, PLANET_TYPES, findPreset, listPresets, validateParams, normalizeParam, resolvePlanetParams,
} from '../engine/Planet.js';
export { PlanetRenderer } from '../engine/PlanetRenderer.js';
export {
  PlanetWeather, WEATHER_TYPES, MAX_WEATHER_SYSTEMS, latLonToDirection, directionToLatLon, normalizeWeatherSystem,
} from '../engine/weather.js';
export { PlanetViewer } from '../engine/PlanetViewer.js';
export {
  ADDONS, loadAddon, registerAddon, getAddon, addonStatus, onAddonChange, isAddonEnabled, setAddonEnabled,
} from '../engine/addons.js';
export { bakePlanet } from '../engine/PlanetBaker.js';
export { PlanetPass } from './PlanetPass.js';
export {
  DEFAULT_PARAMS, PLANET_PRESETS, GAS_PRESETS, STAR_PRESETS,
  GAS_DEFAULTS, STAR_DEFAULTS, migrateParams,
} from '../engine/presets.js';
export { DEFAULT_STAR_BODY } from '../engine/star.js';
export { PARAM_DOCS } from './paramDocs.js';
export * from '../engine/graph/index.js';
// simulated terrain (terrain.mode 'simulated'): plate tectonics, erosion and
// climate run once, then drawn from the baked maps (planet.setSimulation)
// (also on its own, without three.js: procedural-planets/simulation)
export * from './simulation.js';

export const VERSION = '0.6.0';
