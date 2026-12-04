import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { Planet, DEFAULT_PARAMS, PLANET_PRESETS } from '../src/lib/index.js';
import {
  buildTreeModels, buildLeafTexture, buildLeafTextureAsync, buildBarkTexture, SPECIES,
} from '../src/engine/forest/treeModels.js';
import { TREE_COVER_GLSL } from '../src/engine/forest/forestGLSL.js';
import { TREE_PLACE_GLSL } from '../src/engine/forest/forestRenderGLSL.js';
import { forestInReach } from '../src/engine/forest/forestUniforms.js';
import {
  addonStatus, getAddon, loadAddon, onAddonChange, registerAddon, isAddonEnabled, setAddonEnabled,
} from '../src/lib/index.js';
import { TreesAddon } from '../src/lib/addons/trees.js';
import { createTerrainMaterial } from '../src/engine/materials.js';

describe('tree models', () => {
  const models = buildTreeModels();

  it('builds every species with bark and foliage in one geometry', () => {
    expect(models.map((m) => m.name)).toEqual(SPECIES);
    for (const { geometry, bounds } of models) {
      for (const name of ['position', 'normal', 'uv', 'aLeaf', 'aAO', 'aCanopy', 'aWind']) {
        expect(geometry.attributes[name], name).toBeDefined();
      }
      const leaf = geometry.attributes.aLeaf.array;
      expect(leaf.some((v) => v > 0.5)).toBe(true);
      expect(leaf.some((v) => v < 0.5)).toBe(true);
      const tris = geometry.index.count / 3;
      // light enough to instance a few hundred near the camera
      expect(tris).toBeGreaterThan(300);
      expect(tris).toBeLessThan(8000);
      // the impostor sphere holds the whole tree (unit height)
      const box = geometry.boundingBox;
      expect(box.min.y).toBeGreaterThanOrEqual(-0.05);
      expect(box.max.y).toBeLessThanOrEqual(1.1);
      expect(bounds.radius).toBeGreaterThan(0.3);
      for (const c of [box.min, box.max]) {
        expect(Math.hypot(c.x, c.y - bounds.centerY, c.z)).toBeLessThanOrEqual(bounds.radius * 1.5);
      }
    }
  });

  it('draws a leaf atlas with foliage in all four cells, and a tiling bark', () => {
    const tex = buildLeafTexture(256);
    const { data, width } = tex.image;
    const half = width / 2;
    for (const [ox, oy] of [[0, 0], [half, 0], [0, half], [half, half]]) {
      let covered = 0;
      for (let y = oy; y < oy + half; y++) for (let x = ox; x < ox + half; x++) if (data[(y * width + x) * 4 + 3] > 0) covered++;
      expect(covered / (half * half)).toBeGreaterThan(0.08);
    }
    const bark = buildBarkTexture(64);
    expect(bark.wrapS).toBe(THREE.RepeatWrapping);
    expect(bark.image.data.length).toBe(64 * 64 * 4);
  });

  it('draws the same leaf atlas in slices as at once', async () => {
    let slices = 0;
    const a = buildLeafTexture(256).image.data;
    const b = (await buildLeafTextureAsync(256, async () => { slices++; })).image.data;
    expect(slices).toBeGreaterThan(8);
    expect(b).toEqual(a);
  });
});

describe('forest parameters', () => {
  it('sizes the trees in metres through unitScale', () => {
    const planet = new Planet({ preset: 'terran' });
    const u = planet.uniforms;
    expect(u.uTreeH.value).toBeCloseTo(DEFAULT_PARAMS.treeHeight / DEFAULT_PARAMS.unitScale);
    planet.set({ unitScale: 50, treeHeight: 30, treeDistance: 3000 });
    expect(u.uTreeH.value).toBeCloseTo(0.6);
    expect(u.uMetre.value).toBeCloseTo(0.02);
    const [mesh, full, max, band] = u.uTreeRanges.value.toArray();
    expect(max).toBeCloseTo(60);
    expect(mesh).toBeLessThan(full);
    expect(full).toBeLessThanOrEqual(max);
    expect(band).toBeLessThan(mesh);
    planet.dispose();
  });

  it('switches off with treesEnabled or a zero density, and per preset', () => {
    const planet = new Planet({ preset: 'terran' });
    expect(planet.uniforms.uTreeDensity.value).toBeCloseTo(DEFAULT_PARAMS.treeDensity);
    planet.set('treesEnabled', false);
    expect(planet.uniforms.uTreeDensity.value).toBe(0);
    expect(planet._forestConfig.enabled).toBe(false);
    planet.set({ treesEnabled: true, treeDensity: 0 });
    expect(planet._forestConfig.enabled).toBe(false);
    planet.dispose();
    for (const key of ['moon', 'mars', 'lava', 'ashen']) expect(PLANET_PRESETS[key].patch.treesEnabled, key).toBe(false);
  });

  it('keeps foliage colours live (linear in the shaders)', () => {
    const planet = new Planet({ preset: 'terran' });
    planet.set('colTreeConifer', [0.5, 0.5, 0.5]);
    expect(planet.uniforms.uLeafCol.value[2].x).toBeCloseTo(0.5 ** 2.2);
    planet.dispose();
  });
});

describe('forest placement', () => {
  it('samples the terrain the ground is drawn from, and shades its floor', () => {
    // the placement pass evaluates the same height field and climate as the terrain
    expect(TREE_PLACE_GLSL).toContain('heightField(dir, grad, cLow, mtn)');
    expect(TREE_PLACE_GLSL).toContain('paintHeight(dir)');
    expect(TREE_COVER_GLSL).toContain('climateMoist');
    const m = createTerrainMaterial({}, 6, true);
    expect(m.fragmentShader).toContain('forestFloor(');
    m.dispose();
  });

  it('lists the tiles around the camera, nearest first, within the draw distance', async () => {
    const planet = new Planet({ preset: 'terran' });
    await planet.loadAddons();
    const f = planet.forest;
    const R = planet.params.radius;
    const H = planet.uniforms.uTreeH.value;
    const L = Math.ceil(Math.log2((R * Math.PI / 2) / (32 * H * 0.38)));
    const tileAng = (Math.PI / 2) / (1 << L);
    const maxR = planet.uniforms.uTreeRanges.value.z;
    // a camera near the ground, over the edge between two cube faces
    const cam = new THREE.Vector3(1, 0, 1).normalize().multiplyScalar(R + 35);
    f._enumerate(cam, L, tileAng, maxR, R, R + planet.params.heightScale);
    expect(f._list.length).toBeGreaterThan(100);
    const faces = new Set(f._list.map((t) => t.face));
    expect(faces.size).toBeGreaterThanOrEqual(2);
    const c = cam.clone().normalize();
    for (const t of f._list) {
      expect(t.dir.length()).toBeCloseTo(1);
      // every tile reaches into the ground range (with a tile of slack)
      expect(Math.acos(Math.min(1, t.dir.dot(c))) * R).toBeLessThan(maxR + R * tileAng * 2);
    }
    planet.dispose();
  });
});

describe('close zoom', () => {
  it('lets the orbit camera down to the treetops, slowing zoom and orbit with the altitude', async () => {
    const { PlanetViewer } = await import('../src/engine/PlanetViewer.js');
    const planet = new Planet({ preset: 'terran' });
    const viewer = Object.create(PlanetViewer.prototype);
    viewer.planet = planet;
    viewer.camera = new THREE.PerspectiveCamera();
    viewer.controls = { minDistance: 0, maxDistance: 0, zoomSpeed: 1, rotateSpeed: 1 };
    const p = planet.params;
    const dir = new THREE.Vector3(0.3, 0.4, 0.87).normalize();
    const ground = Math.max(planet.getSurfaceRadius(dir), p.radius + p.seaLevel * p.heightScale);
    viewer.camera.position.copy(dir).multiplyScalar(p.radius * 2.4);
    viewer._fitControls();
    expect(viewer.controls.zoomSpeed).toBe(1);
    viewer.camera.position.copy(dir).multiplyScalar(ground + 1);
    viewer._fitControls();
    // the old limit was 2.2 x the relief above the base radius
    expect(viewer.controls.minDistance).toBeLessThan(ground + 1);
    expect(viewer.controls.minDistance).toBeGreaterThan(ground);
    expect(viewer.controls.zoomSpeed).toBeLessThan(0.05);
    expect(viewer.controls.rotateSpeed).toBeLessThan(0.05);
    planet.dispose();
  });
});

describe('trees addon', () => {
  it('is not loaded with the core: a planet has no forest until it is needed', async () => {
    const planet = new Planet({ preset: 'terran' });
    expect(planet.forest).toBeNull();
    // the terrain's forest floor does not wait for the addon
    expect(planet.uniforms.uTreeDensity.value).toBeCloseTo(DEFAULT_PARAMS.treeDensity);
    const seen = [];
    const off = onAddonChange((name, status) => seen.push(`${name}:${status}`));
    await planet.loadAddons();
    off();
    expect(addonStatus('trees')).toBe('ready');
    expect(getAddon('trees')).toBe(TreesAddon);
    expect(planet.forest).not.toBeNull();
    expect(planet.forest.config.enabled).toBe(true);
    if (seen.length) expect(seen.at(-1)).toBe('trees:ready');
    // live params reach the forest once it exists
    planet.set('treeHeight', 30);
    expect(planet.forest.config.height).toBe(30);
    planet.dispose();
    expect(planet.forest).toBeNull();
  });

  it('skips the addon for a bare planet or another body type', async () => {
    const bare = new Planet({ preset: 'terran', treesEnabled: false });
    await bare.loadAddons();
    expect(bare.forest).toBeNull();
    bare.dispose();
    const gas = new Planet({ type: 'gas' });
    await gas.loadAddons();
    expect(gas.forest).toBeNull();
    gas.dispose();
  });

  it('shares one load, and accepts the eager install', async () => {
    const [a, b] = await Promise.all([loadAddon('trees'), loadAddon('trees')]);
    expect(a).toBe(b);
    expect(await registerAddon(TreesAddon)).toBe(a);
    await expect(loadAddon('nope')).rejects.toThrow(/Unknown addon/);
  });

  it('can be switched off: no forest, no forest floor, params untouched', async () => {
    const planet = new Planet({ preset: 'terran' });
    await planet.loadAddons();
    expect(planet.forest).not.toBeNull();
    const changes = [];
    const off = onAddonChange((name) => changes.push(name));
    setAddonEnabled('trees', false);
    try {
      expect(isAddonEnabled('trees')).toBe(false);
      expect(changes).toContain('trees');
      expect(planet.forest).toBeNull();
      expect(planet.uniforms.uTreeDensity.value).toBe(0);
      expect(planet.params.treesEnabled).toBe(true);
      await planet.loadAddons();
      expect(planet.forest).toBeNull();
      expect(planet._ensureForest()).toBeNull();
      // a new planet created while it is off has no trees either
      const other = new Planet({ preset: 'terran' });
      expect(other.uniforms.uTreeDensity.value).toBe(0);
      other.dispose();
    } finally {
      setAddonEnabled('trees', true);
      off();
    }
    expect(planet.uniforms.uTreeDensity.value).toBeCloseTo(DEFAULT_PARAMS.treeDensity);
    expect(planet._ensureForest()).not.toBeNull();
    planet.dispose();
  });

  it('is fetched only once the camera nears the ground', () => {
    const planet = new Planet({ preset: 'terran' });
    const u = planet.uniforms;
    const top = planet.params.radius + planet.params.heightScale;
    const maxR = u.uTreeRanges.value.z;
    const dir = new THREE.Vector3(0, 0, 1);
    expect(forestInReach(u, dir.clone().multiplyScalar(planet.params.radius * 3), 4)).toBe(false);
    expect(forestInReach(u, dir.clone().multiplyScalar(top + maxR * 3), 4)).toBe(true);
    expect(forestInReach(u, dir.clone().multiplyScalar(top + maxR * 3), 1)).toBe(false);
    planet.dispose();
  });
});
