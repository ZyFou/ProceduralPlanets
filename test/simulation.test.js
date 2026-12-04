import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three';
import {
  Planet, runSimulation, simulatePlanet, normalizeSimSettings, simulationKey, SIM_DEFAULTS, SIM_QUALITY,
  encodeSimBake, decodeSimBake, frameBiomes, riverSegments, SIM_BIOMES, SIM_SEA_LEVEL, RIVER_STRIDE,
} from '../src/lib/index.js';
import { SimulationMaps } from '../src/engine/sim/simTerrainProgram.js';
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
    for (const key of ['elevation', 'ruggedness', 'climate', 'precip', 'plates', 'boundaries', 'rivers']) expect(back[key]).toEqual(bake[key]);
    expect(back.key).toBe(bake.key);
    expect(back.settings).toEqual(normalizeSimSettings(SETTINGS));
    expect(encodeSimBake(back)).toEqual(encoded);
    expect(() => decodeSimBake(new Uint8Array(64))).toThrow(/Not a planet simulation bake/);
    expect(() => decodeSimBake(encoded.subarray(0, encoded.length - 40))).toThrow();
  });

  it('traces the rivers as curves over the land, down to the sea', () => {
    const { bake } = run.done;
    const { rivers, width, height } = bake;
    expect(rivers).toBeInstanceOf(Float32Array);
    expect(rivers.length % RIVER_STRIDE).toBe(0);
    const reaches = rivers.length / RIVER_STRIDE;
    expect(reaches).toBeGreaterThan(50);
    const texel = (lon, lat) => {
      const x = Math.min(width - 1, Math.max(0, Math.floor((lon / (2 * Math.PI) + 0.5) * width)));
      const y = Math.min(height - 1, Math.max(0, Math.floor((lat / Math.PI + 0.5) * height)));
      return y * width + x;
    };
    let onLand = 0, strongest = 0;
    for (let i = 0; i < rivers.length; i += RIVER_STRIDE) {
      for (let k = 0; k < 6; k += 2) {
        expect(Math.abs(rivers[i + k])).toBeLessThanOrEqual(Math.PI + 1e-6);
        expect(Math.abs(rivers[i + k + 1])).toBeLessThanOrEqual(Math.PI / 2 + 1e-6);
      }
      expect(rivers[i + 6]).toBeGreaterThanOrEqual(0);
      expect(rivers[i + 7]).toBeLessThanOrEqual(1);
      // (a river only grows downstream: the main rivers come first)
      strongest = Math.max(strongest, rivers[i + 7]);
      if (bake.elevation[texel(rivers[i + 2], rivers[i + 3])] > 0) onLand++;
    }
    expect(onLand / reaches).toBeGreaterThan(0.9);
    expect(strongest).toBeGreaterThan(0.3);
    expect(rivers[7]).toBeGreaterThanOrEqual(rivers[rivers.length - 1]);

    const pieces = riverSegments(rivers, 3);
    expect(pieces.length).toBe(reaches * 3 * 6);
    // pieces of a reach run end to end, from its upstream end to its downstream end
    const deg = 180 / Math.PI;
    expect(pieces[0]).toBeCloseTo(rivers[0] * deg, 3);
    expect(pieces[1]).toBeCloseTo(rivers[1] * deg, 3);
    expect(pieces[6]).toBeCloseTo(pieces[3], 5);
    expect(pieces[16]).toBeCloseTo(rivers[5] * deg, 3);
    expect(pieces[17]).toBeCloseTo(rivers[7], 5);
    expect(riverSegments(null).length).toBe(0);
  });

  it('finds every river on the map the planet reads, and cuts its bed', () => {
    const { bake } = run.done;
    const maps = new SimulationMaps();
    maps.setFrame(bake);
    const pieces = riverSegments(bake.rivers, 4);
    const rad = Math.PI / 180;
    let checked = 0;
    for (let i = 0; i < pieces.length; i += 6) {
      const lon = pieces[i] * rad, lat = pieces[i + 1] * rad;
      if (Math.abs(lat) > 1.45) continue;
      // (a narrow river: at a confluence a wide one would hide its tributary's line)
      const r = maps.riverAt(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon), 0.1);
      expect(r[1]).toBeLessThan(0.02);
      checked++;
    }
    expect(checked).toBeGreaterThan(200);
    // far from any river: nothing
    expect(maps.riverAt(0, 1, 0)[0]).toBe(1e3);

    // on the planet: the bed lies below the ground it would be without rivers
    const planet = new Planet({ seed: 7, terrain: { mode: 'simulated' }, seaLevel: SIM_SEA_LEVEL });
    planet.setSimulation(bake);
    // a main river, well inland
    let k = 0;
    const high = (i) => {
      const x = Math.floor((bake.rivers[i + 2] / (2 * Math.PI) + 0.5) * bake.width) % bake.width;
      const y = Math.min(bake.height - 1, Math.floor((bake.rivers[i + 3] / Math.PI + 0.5) * bake.height));
      return bake.elevation[y * bake.width + x] > 600 && Math.abs(bake.rivers[i + 3]) < 1.2;
    };
    while (k < bake.rivers.length && !high(k)) k += RIVER_STRIDE;
    expect(k).toBeLessThan(bake.rivers.length);
    const lon = bake.rivers[k + 2], lat = bake.rivers[k + 3];
    const dir = new THREE.Vector3(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon));
    const program = planet._simProgram;
    const seed = planet.uniforms.uSeedOffset.value;
    // (the planet draws its rivers with meanders: find the water next to the traced line)
    let wet = null;
    for (let a = 0; a < 400 && !wet; a++) {
      const p = dir.clone().add(new THREE.Vector3(Math.sin(a * 2.4), Math.cos(a * 1.7), Math.sin(a * 0.9)).multiplyScalar(a * 4e-5)).normalize();
      if (planet._simMaps.riverAt(p.x, p.y, p.z, 1, [0, 0, 0, 0], seed)[0] < -0.01) wet = p;
    }
    expect(wet).not.toBeNull();
    // level water, a little below the smooth ground of the maps
    const ground = planet._simMaps.sample(wet.x, wet.y, wet.z)[0];
    expect(ground).toBeGreaterThan(SIM_SEA_LEVEL + 0.004);
    planet.uniforms.uRiverWidth.value = 1;
    const bed = program.evaluate(wet).height;
    expect(bed).toBeLessThan(ground);
    expect(bed).toBeGreaterThan(ground - 0.01);
    // without rivers the small relief is back
    planet.uniforms.uRiverWidth.value = 0;
    expect(program.evaluate(wet).height).not.toBeCloseTo(bed, 6);
    planet.uniforms.uRiverWidth.value = 1;
    planet.dispose();
  });

  it('still loads a bake written before the rivers', () => {
    const { bake } = run.done;
    const encoded = encodeSimBake({ ...bake, rivers: null });
    // the same bake in the first format: no river count in its header
    const magic = 'PPSIM1\n'.length;
    const headLength = new DataView(encoded.buffer, encoded.byteOffset).getUint32(magic, true);
    const header = JSON.parse(new TextDecoder().decode(encoded.subarray(magic + 4, magic + 4 + headLength)));
    expect(header.version).toBe(2);
    header.version = 1;
    delete header.rivers;
    const head = new TextEncoder().encode(JSON.stringify(header));
    const old = new Uint8Array(magic + 4 + head.length + encoded.length - (magic + 4 + headLength));
    old.set(encoded.subarray(0, magic));
    new DataView(old.buffer).setUint32(magic, head.length, true);
    old.set(head, magic + 4);
    old.set(encoded.subarray(magic + 4 + headLength), magic + 4 + head.length);
    const back = decodeSimBake(old);
    expect(back.elevation).toEqual(bake.elevation);
    expect(back.rivers.length).toBe(0);
    const maps = new SimulationMaps();
    maps.setFrame(back);
    expect(maps.riverAt(1, 0, 0)[0]).toBe(1e3);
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
