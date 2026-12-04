// procedural-planets/simulation: the planet simulation on its own, without
// three.js or the engine. For a Web Worker or a server that only simulates:
// the maps it produces are what planet.setSimulation() takes. The main entry
// re-exports everything here.
export {
  runSimulation, simulatePlanet, normalizeSimSettings, simulationKey, SIM_DEFAULTS, SIM_QUALITY, SIM_VERSION,
} from '../engine/sim/PlanetSimulation.js';
export { encodeSimBake, decodeSimBake, frameBiomes, SIM_SEA_LEVEL, SIM_KM_RANGE } from '../engine/sim/simBake.js';
export { BIOMES as SIM_BIOMES } from '../engine/sim/Climate.js';
export { riverSegments, RIVER_STRIDE } from '../engine/sim/Rivers.js';
