import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three';
import {
  Planet, runSimulation, simulatePlanet, normalizeSimSettings, simulationKey, SIM_DEFAULTS, SIM_QUALITY,
  encodeSimBake, decodeSimBake, frameBiomes, SIM_BIOMES, SIM_SEA_LEVEL,
} from '../src/lib/index.js';
import { getSimGrid } from '../src/engine/sim/SimGrid.js';
import { heightFraction } from '../src/engine/sim/simBake.js';
import { terrainDraftState } from '../src/project/terrainDraft.js';

const SETTINGS = { seed: 7, quality: 'draft', duration: 150, plates: 8 };

function drain(settings) {
  const frames = [];
  let done = null, last = 0, ordered = true;
  for (const event of runSimulation(settings)) {
    if (event.type === 'frame') frames.push(event.frame);
    else if (event.type === 'progress') { if (event.progress < last - 1e-9) ordered = false; last = event.progress; } else done = event;
  }
  return { frames, done, ordered, last };
}

describe('simulation grid', () => {
  const grid = getSimGrid(16);

  it('covers the sphere with symmetric neighbours', () => {
    expect(grid.count).toBe(6 * 16 * 16);
    let area = 0;
    for (let c = 0; c < grid.count; c++) {
      area += grid.area[c];
      for (let j = 0; j < 8; j++) {
        const t = grid.nbr[c * 8 + j];
        if (t < 0) continue;
        let back = false;
        for (let k = 0; k < 8; k++) if (grid.nbr[t * 8 + k] === c) back = true;
        expect(back).toBe(true);
      }
    }
    expect(area / grid.count).toBeCloseTo(1, 5);
  });

  it('finds the cell of every cell centre, and interpolates with weights that sum to 1', () => {
    const o = new Float64Array(8);
    for (let c = 0; c < grid.count; c += 7) {
      const x = grid.dirs[c * 3], y = grid.dirs[c * 3 + 1], z = grid.dirs[c * 3 + 2];
      expect(grid.cellOf(x, y, z)).toBe(c);
      grid.bilinear(x, y, z, o);
      expect(o[4] + o[5] + o[6] + o[7]).toBeCloseTo(1, 6);
    }
  });
});

describe('simulation settings', () => {
  it('clamps and completes settings, and drops unknown keys', () => {
    const s = normalizeSimSettings({ plates: 400, land: -3, quality: 'ultra', extra: 1 });
    expect(s).toEqual({ ...SIM_DEFAULTS, plates: 24, land: 0.08 });
    expect(Object.keys(SIM_QUALITY)).toContain(s.quality);
  });

  it('keys identify a result: stable for equal settings, different otherwise', () => {
    expect(simulationKey({})).toBe(simulationKey(SIM_DEFAULTS));
    expect(simulationKey({ seed: 1 })).not.toBe(simulationKey({ seed: 2 }));
    expect(simulationKey({ rainfall: 1.2 })).not.toBe(simulationKey({}));
    expect(simulationKey({})).toMatch(/^sim\d+-[0-9a-f]{16}$/);
  });
});

describe('planet simulation', () => {
  let run;
  beforeAll(() => { run = drain(SETTINGS); });

  it('reports rising progress, a timeline of keyframes and a final bake', () => {
    const { frames, done, ordered, last } = run;
    expect(ordered).toBe(true);
    expect(last).toBe(1);
    expect(frames.length).toBeGreaterThan(8);
    for (let i = 1; i < frames.length; i++) expect(frames[i].t).toBeGreaterThan(frames[i - 1].t);
    const { bake } = done;
    expect(bake.width).toBe(SIM_QUALITY.draft.fine * 4);
    expect(bake.height).toBe(SIM_QUALITY.draft.fine * 2);
    expect(bake.key).toBe(simulationKey(SETTINGS));
    expect(bake.t).toBeCloseTo(150, 3);
    expect(bake.elevation.length).toBe(bake.width * bake.height);
  });

  it('keeps the land share it was asked for, with relief on both sides of the sea', () => {
    const { bake } = run.done;
    for (const frame of [run.frames[0], run.frames.at(-1)]) {
      expect(frame.stats.land).toBeGreaterThan(SIM_DEFAULTS.land - 0.05);
      expect(frame.stats.land).toBeLessThan(SIM_DEFAULTS.land + 0.05);
    }
    expect(bake.stats.peak).toBeGreaterThan(1.5);
    expect(bake.stats.deep).toBeLessThan(-4);
    expect(bake.stats.meanTemp).toBeGreaterThan(5);
    expect(bake.stats.meanTemp).toBeLessThan(25);
  });

  it('is deterministic: the same settings give the same planet', () => {
    const again = drain(SETTINGS).done.bake;
    expect(again.elevation).toEqual(run.done.bake.elevation);
    expect(again.climate).toEqual(run.done.bake.climate);
    const other = drain({ ...SETTINGS, seed: 8 }).done.bake;
    expect(other.elevation).not.toEqual(run.done.bake.elevation);
  });

  it('round-trips a bake through its compressed form', () => {
    const { bake, encoded } = run.done;
    expect(encoded.length).toBeLessThan(bake.width * bake.height * 10 * 0.6);
    const back = decodeSimBake(encoded);
    for (const key of ['elevation', 'ruggedness', 'climate', 'precip', 'plates', 'boundaries']) expect(back[key]).toEqual(bake[key]);
    expect(back.key).toBe(bake.key);
    expect(back.settings).toEqual(normalizeSimSettings(SETTINGS));
    expect(encodeSimBake(back)).toEqual(encoded);
    expect(() => decodeSimBake(new Uint8Array(64))).toThrow(/Not a planet simulation bake/);
    expect(() => decodeSimBake(encoded.subarray(0, encoded.length - 40))).toThrow();
  });

  it('classifies biomes over land, sea and ice', () => {
    const { bake } = run.done;
    const biomes = frameBiomes(bake);
    const seen = new Set(biomes);
    expect(seen.has(0)).toBe(true);                                       // ocean
    expect([...seen].every((id) => id < SIM_BIOMES.length)).toBe(true);
    expect(seen.size).toBeGreaterThan(5);
  });

  it('runs in slices on the calling thread, and stops when aborted', async () => {
    const controller = new AbortController();
    let frames = 0;
    const result = await simulatePlanet({ ...SETTINGS, duration: 60 }, {
      sliceMs: 4, encode: false, onFrame: () => { if (++frames === 2) controller.abort(); }, signal: controller.signal,
    });
    expect(result).toBeNull();
    expect(frames).toBe(2);
  });

  it('draws a Planet from the bake: land where the maps have land', () => {
    const { bake, encoded } = run.done;
    const planet = new Planet({ seaLevel: SIM_SEA_LEVEL, terrain: { mode: 'simulated' }, simulation: encoded });
    expect(planet.terrain.mode).toBe('simulated');
    expect(planet.simulation.key).toBe(bake.key);
    const p = planet.params;
    const sea = p.radius + p.heightScale * SIM_SEA_LEVEL;
    const dir = new THREE.Vector3();
    let land = 0, checked = 0;
    for (let y = 2; y < bake.height - 2; y += 9) {
      for (let x = 0; x < bake.width; x += 13) {
        const km = bake.elevation[y * bake.width + x] / 2000;
        if (Math.abs(km) < 0.8) continue;   // (coasts: the sub-texel relief decides)
        const lat = ((y + 0.5) / bake.height - 0.5) * Math.PI, lon = ((x + 0.5) / bake.width - 0.5) * 2 * Math.PI;
        dir.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
        const r = planet.getSurfaceRadius(dir);
        checked++;
        if ((r > sea) === (km > 0)) land++;
      }
    }
    expect(checked).toBeGreaterThan(200);
    expect(land / checked).toBeGreaterThan(0.97);

    // keyframes swap in place: same program, new surface
    const program = planet._terrainProgram;
    const before = program.signature;
    planet.setSimulation(run.frames[0]);
    expect(planet._terrainProgram).toBe(program);
    expect(program.signature).not.toBe(before);
    planet.setSimulation(null);
    expect(planet.simulation).toBeNull();
    expect(planet.getSurfaceRadius(dir.set(1, 0, 0))).toBeLessThan(sea);
    expect(planet.serialize().terrain).toEqual({ mode: 'simulated' });
    planet.dispose();
  });

  it('maps elevations onto the height fraction monotonically, the sea level between', () => {
    let previous = -1;
    for (let km = -9; km <= 9; km += 0.05) {
      const h = heightFraction(km);
      expect(h).toBeGreaterThanOrEqual(previous);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(1);
      previous = h;
    }
    expect(heightFraction(0)).toBeCloseTo(SIM_SEA_LEVEL, 6);
    expect(heightFraction(-0.001)).toBeLessThan(SIM_SEA_LEVEL);
    expect(heightFraction(0.001)).toBeGreaterThan(SIM_SEA_LEVEL);
  });
});

describe('simulated terrain in a project', () => {
  it('needs no graph to be a valid, recoverable terrain', () => {
    const terrain = { mode: 'simulated', graph: null, simulation: { ...SIM_DEFAULTS, key: simulationKey({}) } };
    const state = terrainDraftState({ terrain, editor: {} });
    expect(state.valid).toBe(true);
    expect(state.recoverable).toBe(true);
    expect(state.candidate).toBe(terrain);
  });
});
