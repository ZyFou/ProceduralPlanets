// Type declarations for procedural-planets/simulation (re-exported by the main entry).

/** Settings of a planet simulation (see normalizeSimSettings for the ranges). */
export interface SimulationSettings {
  seed: number;
  /** Tectonic plates at the start (4 - 24). */
  plates: number;
  /** Simulated time, million years (50 - 3000). */
  duration: number;
  /** Share of the surface above the sea (0.08 - 0.7). */
  land: number;
  /** 1 = Earth's plate speeds. */
  plateSpeed: number;
  /** River and weathering strength (0 - 2.5). */
  erosion: number;
  /** Global temperature offset, degrees C. */
  temperature: number;
  /** 1 = Earth's mean precipitation. */
  rainfall: number;
  quality: 'draft' | 'standard' | 'high';
}
/** One set of latitude / longitude maps (row 0 = south pole, column 0 = longitude -180). */
export interface SimulationFrame {
  width: number;
  height: number;
  /** Simulated time, million years. */
  t: number;
  /** km * 2000, sea level 0. */
  elevation: Int16Array;
  ruggedness: Uint8Array;
  /** RGBA: sea-level temperature, moisture index, continentality, river strength. */
  climate: Uint8Array;
  /** sqrt-coded precipitation. */
  precip: Uint8Array;
  plates: Uint8Array;
  /** 0 none, 1 convergent, 2 divergent, 3 transform. */
  boundaries: Uint8Array;
  /**
   * The river network (bakes only): RIVER_STRIDE values per reach, a
   * quadratic Bezier on the sphere: longitude, latitude (radians) of its
   * upstream end, of its control point and of its downstream end, then its
   * strength (0..1) upstream and downstream. See riverSegments().
   */
  rivers?: Float32Array | null;
  stats?: SimulationStats | null;
}
export interface SimulationStats { land: number; ice: number; peak: number; deep: number; meanTemp: number; landRain: number; plates: number }
export interface SimulationEvent { t: number; type: 'collision' | 'rift' | 'subducted'; plates: number[] }
/** The final frame of a simulation, at full resolution. */
export interface SimulationBake extends SimulationFrame { key: string | null; settings: SimulationSettings | null; events: SimulationEvent[] }
export type SimulationRunEvent =
  | { type: 'progress'; phase: 'tectonics' | 'relief' | 'climate' | 'erosion' | 'bake'; progress: number; t: number }
  | { type: 'frame'; frame: SimulationFrame }
  | { type: 'done'; bake: SimulationBake; encoded: Uint8Array | null; events: SimulationEvent[] };
export const SIM_VERSION: number;
export const SIM_DEFAULTS: Readonly<SimulationSettings>;
export const SIM_QUALITY: Record<SimulationSettings['quality'], { tect: number; fine: number; frames: number }>;
/** Height fraction of a simulated planet's sea level (set the seaLevel parameter to it). */
export const SIM_SEA_LEVEL: number;
export const SIM_KM_RANGE: number;
export const SIM_BIOMES: { id: string; label: string; color: [number, number, number] }[];
/** Complete, clamped settings from any input. */
export function normalizeSimSettings(input?: Partial<SimulationSettings>): SimulationSettings;
/** Identity of a simulation's result: equal keys mean equal planets. */
export function simulationKey(input?: Partial<SimulationSettings>): string;
/** The simulation as a generator: drain it in a worker, or step it yourself. */
export function runSimulation(settings?: Partial<SimulationSettings>, options?: { encode?: boolean }): Generator<SimulationRunEvent, void, void>;
/** Run a simulation in slices on the calling thread. Resolves with null when aborted. */
export function simulatePlanet(settings?: Partial<SimulationSettings>, options?: {
  onProgress?: (event: Extract<SimulationRunEvent, { type: 'progress' }>) => void;
  onFrame?: (frame: SimulationFrame) => void;
  signal?: AbortSignal;
  sliceMs?: number;
  encode?: boolean;
}): Promise<{ bake: SimulationBake; encoded: Uint8Array | null; events: SimulationEvent[] } | null>;
/** Compress a bake (or any frame) into one Uint8Array. */
export function encodeSimBake(bake: SimulationFrame | SimulationBake): Uint8Array;
export function decodeSimBake(bytes: Uint8Array | ArrayBuffer): SimulationBake;
/** Biome id per texel (index into SIM_BIOMES). */
export function frameBiomes(frame: SimulationFrame): Uint8Array;
/** Values per reach of a river network (SimulationFrame.rivers). */
export const RIVER_STRIDE: 8;
/**
 * A river network as straight pieces, `steps` (default 4) per reach, in
 * degrees: 6 values per piece (longitude, latitude, strength 0..1 of its
 * upstream end, then of its downstream end).
 */
export function riverSegments(rivers: Float32Array | null | undefined, steps?: number): Float32Array;
