import * as THREE from 'three';
import { NOISE_UNIFORMS_GLSL, NOISE_FUNCTIONS_GLSL } from '../noiseGLSL.js';
import { TOON_GLSL, ATMOSPHERE_GLSL, CLOUD_FIELD_GLSL, SURFACE_GLSL } from '../surfaceGLSL.js';
import { PLANET_PAINT_GLSL } from '../../paint/planetPaintGLSL.js';
import { buildTreeModels, buildLeafTexture, buildBarkTexture, SPECIES } from './treeModels.js';
import {
  TREE_UNIFORMS_GLSL, TREE_COVER_GLSL, TREE_PLACE_GLSL, TREE_COMMON_GLSL, HEMI_OCT_GLSL, TREE_SHADOW_GLSL,
  TREE_MESH_VERTEX, TREE_MESH_FRAGMENT, TREE_IMPOSTOR_VERTEX, TREE_IMPOSTOR_FRAGMENT,
} from './forestGLSL.js';

// ============================================================================
// PlanetForest — trees on the terrain, GPU-placed, in two levels of detail.
//
// Placement. Tree candidates live in 32 x 32 tiles on an equal-angle cube
// map, one candidate per cell at about a third of a tree height apart. A
// tile is "baked" by drawing it into a slot of an RGBA32F atlas: the
// fragment shader evaluates the terrain's own height field and climate
// (forestGLSL TREE_PLACE_GLSL) and writes the tree's position and packed
// traits, or nothing. The trees therefore follow every terrain edit, graph
// terrain and painted height without a CPU copy of the terrain.
//
// Candidates are stored in RANK order (a bit-reversed Morton sequence): any
// prefix of a tile is an even subset. Density falls off past the full-density
// range (treeKeep: the share kept ~ 1 / distance^2, drawn up to 1.5x larger),
// so a far tile bakes and draws only its first rows.
//
// Drawing.
//  - impostors: a 64-quad chunk geometry instanced per (tile, chunk); the
//    vertex shader fetches each candidate from the atlas, drops the empty
//    and thinned ones and builds a camera-facing quad textured from the
//    hemi-octahedral impostor atlas (8 x 8 views per species, baked once
//    from the meshes). The CPU only lists the chunks of the tiles in view.
//  - meshes: near tiles are read back asynchronously (PBO + fence, no
//    stall); the trees within the mesh range and the frustum are instanced
//    per species, cross-fading into the impostors (dithered).
//
// Culling: tiles by range, horizon and frustum (with their height bounds
// from the CPU height sampler); candidates by thinning rank and distance in
// the vertex shader; meshes per tree on the CPU.
// ============================================================================

const TILE = 32;                 // candidates per tile side
const PER_TILE = TILE * TILE;
const CHUNK = 64;                // candidates per impostor instance
const FRAMES = 8;                // impostor views per side (hemi-octahedral)
const FRAME_PX = 128;
const IMP_ATLAS = FRAME_PX * FRAMES * 2;   // 2 x 2 species
const SLOT_COLS = 32;            // tiles per atlas row (1024 texels)
// Atlas slots in three sizes: far tiles bake only their first rows (the
// thinned far field), so most of them fit an 8- or 16-row slot. In units of
// full 32-row slots: [0, 768) full, [768, 1280) halves, [1280, 2048) quarters.
const SLOT_SPLIT = [[0, 768, 32], [768, 1280, 16], [1280, 2048, 8]];
const SLOT_CAPS = [8, 16, 32];
const BAKE_ROWS_PER_FRAME = 320; // candidate rows (x 32) baked per frame
const SHADOW_SIZE = 2048;        // tree shadow map (per cascade)
const BOUNDS_PER_FRAME = 8;      // tile height bounds sampled per frame (CPU, nearest first)

// the equal-angle cube faces (must match TREE_PLACE_GLSL)
const FACE_N = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const FACE_U = [[0, 0, -1], [0, 0, 1], [1, 0, 0], [1, 0, 0], [1, 0, 0], [-1, 0, 0]];
const FACE_V = [[0, 1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [0, 1, 0], [0, 1, 0]];

function faceDir(f, a, b, out) {
  const tu = Math.tan(a), tv = Math.tan(b);
  const n = FACE_N[f], u = FACE_U[f], v = FACE_V[f];
  out.set(n[0] + tu * u[0] + tv * v[0], n[1] + tu * u[1] + tv * v[1], n[2] + tu * u[2] + tv * v[2]);
  return out.normalize();
}

const srgbToLinear = (c) => Math.pow(Math.max(c, 0), 2.2);

const QUAD_VERTEX = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

function placeFragment(octaves, functions) {
  return `precision highp float;
#define OCTAVES ${octaves}
${NOISE_UNIFORMS_GLSL}
${functions}
${TOON_GLSL}
${ATMOSPHERE_GLSL}
${SURFACE_GLSL}
${PLANET_PAINT_GLSL}
${TREE_UNIFORMS_GLSL}
${TREE_COVER_GLSL}
${TREE_PLACE_GLSL}`;
}

const RENDER_PREFIX = `
${NOISE_UNIFORMS_GLSL}
${TOON_GLSL}
${ATMOSPHERE_GLSL}
${CLOUD_FIELD_GLSL}
${TREE_UNIFORMS_GLSL}
${TREE_SHADOW_GLSL}
${TREE_COMMON_GLSL}
`;

// ------------------------------------------------------------ shared assets
// Tree geometries and textures are the same for every planet (built once);
// impostor atlases depend on the foliage / bark colours and the renderer,
// and are shared between planets with the same palette.
let _models = null;
function models() {
  if (!_models) {
    _models = {
      trees: buildTreeModels(),
      leafTex: buildLeafTexture(),
      barkTex: buildBarkTexture(),
    };
  }
  return _models;
}

const _atlases = new WeakMap();   // renderer -> Map(key -> { albedo, normal, refs })

function hemiOctDecode(u, v, out) {
  const px = u * 2 - 1, py = v * 2 - 1;
  const x = (px + py) * 0.5, z = (px - py) * 0.5;
  return out.set(x, 1 - Math.abs(x) - Math.abs(z), z).normalize();
}

function bakeImpostors(renderer, key, uniforms) {
  let map = _atlases.get(renderer);
  if (!map) { map = new Map(); _atlases.set(renderer, map); }
  const hit = map.get(key);
  if (hit) { hit.refs++; return hit; }
  const { trees, leafTex, barkTex } = models();
  const make = () => new THREE.WebGLRenderTarget(IMP_ATLAS, IMP_ATLAS, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });
  const albedo = make(), normal = make();
  const mat = new THREE.ShaderMaterial({
    name: 'pp.trees.bake',
    defines: { TREE_BAKE: 1 },
    uniforms: {
      ...uniforms, uLeafTex: { value: leafTex }, uBarkTex: { value: barkTex }, uBakeMode: { value: 0 }, uBakeSpecies: { value: 0 },
      uBakeRight: { value: new THREE.Vector3() }, uBakeUp: { value: new THREE.Vector3() },
      uBakeDir: { value: new THREE.Vector3() }, uBakeSphere: { value: new THREE.Vector4() },
    },
    vertexShader: RENDER_PREFIX + TREE_MESH_VERTEX,
    fragmentShader: RENDER_PREFIX + TREE_MESH_FRAGMENT,
    side: THREE.DoubleSide,
  });
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(trees[0].geometry, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10);
  cam.matrixAutoUpdate = false;
  const prevTarget = renderer.getRenderTarget();
  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevAuto = renderer.autoClear;
  renderer.autoClear = false;
  const D = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), P = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  for (const [pass, rt] of [[0, albedo], [1, normal]]) {
    rt.texture.generateMipmaps = false;     // once, after the last view
    mat.uniforms.uBakeMode.value = pass;
    rt.scissorTest = false;
    rt.viewport.set(0, 0, IMP_ATLAS, IMP_ATLAS);
    renderer.setRenderTarget(rt);
    // empty texels: a dull foliage colour / a normal facing the viewer at
    // mid depth, so the mips and the linear filter do not darken the
    // silhouettes
    if (pass === 0) renderer.setClearColor(new THREE.Color(0.32, 0.38, 0.24), 0);
    else renderer.setClearColor(new THREE.Color(0.5, 0.5, 0.75), 0.5);
    renderer.clear(true, true, false);
    rt.scissorTest = true;
    for (let s = 0; s < trees.length; s++) {
      const { geometry, bounds } = trees[s];
      mesh.geometry = geometry;
      mat.uniforms.uBakeSpecies.value = s;
      const ox = (s & 1) * FRAMES * FRAME_PX, oy = (s >> 1) * FRAMES * FRAME_PX;
      const r = bounds.radius;
      cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r;
      cam.near = 0.01; cam.far = r * 4;
      cam.updateProjectionMatrix();
      for (let j = 0; j < FRAMES; j++) {
        for (let i = 0; i < FRAMES; i++) {
          hemiOctDecode(i / (FRAMES - 1), j / (FRAMES - 1), D);
          if (Math.abs(D.y) > 0.9999) R.set(1, 0, 0); else R.crossVectors(Y, D).normalize();
          U.crossVectors(D, R);
          P.set(0, bounds.centerY, 0).addScaledVector(D, r * 2);
          cam.matrixWorld.makeBasis(R, U, D).setPosition(P);
          mat.uniforms.uBakeRight.value.copy(R);
          mat.uniforms.uBakeUp.value.copy(U);
          mat.uniforms.uBakeDir.value.copy(D);
          mat.uniforms.uBakeSphere.value.set(0, bounds.centerY, 0, r);
          cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
          rt.viewport.set(ox + i * FRAME_PX, oy + j * FRAME_PX, FRAME_PX, FRAME_PX);
          rt.scissor.copy(rt.viewport);
          renderer.setRenderTarget(rt);
          renderer.clear(false, true, false);
          renderer.render(scene, cam);
        }
      }
    }
    // one empty draw with mipmapping on: three regenerates the chain
    rt.scissorTest = false;
    rt.viewport.set(0, 0, IMP_ATLAS, IMP_ATLAS);
    rt.texture.generateMipmaps = true;
    mesh.visible = false;
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    mesh.visible = true;
  }
  renderer.setClearColor(prevClear, prevAlpha);
  renderer.autoClear = prevAuto;
  renderer.setRenderTarget(prevTarget);
  mat.dispose();
  const entry = { albedo, normal, refs: 1, key, map };
  map.set(key, entry);
  return entry;
}

function releaseImpostors(entry) {
  if (!entry || --entry.refs > 0) return;
  entry.map.delete(entry.key);
  entry.albedo.dispose();
  entry.normal.dispose();
}

// ------------------------------------------------------------ geometries
function chunkGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  const corner = new Float32Array(CHUNK * 4 * 2);
  const index = new Float32Array(CHUNK * 4);
  const idx = new Uint16Array(CHUNK * 6);
  const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let q = 0; q < CHUNK; q++) {
    for (let c = 0; c < 4; c++) {
      corner[(q * 4 + c) * 2] = C[c][0];
      corner[(q * 4 + c) * 2 + 1] = C[c][1];
      index[q * 4 + c] = q;
    }
    idx.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
  }
  // three needs a position attribute to size the draw
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(CHUNK * 4 * 3), 3));
  g.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
  g.setAttribute('aIndex', new THREE.BufferAttribute(index, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.instanceCount = 0;
  return g;
}

function setInstances(geo, name, size, data, count) {
  let attr = geo.attributes[name];
  if (!attr || attr.array.length < count * size) {
    let cap = attr ? attr.array.length / size : 256;
    while (cap < count) cap *= 2;
    if (attr) geo.dispose();
    delete geo._maxInstanceCount;
    attr = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(name, attr);
  }
  attr.array.set(data.subarray(0, count * size));
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, Math.max(1, count) * size);
  attr.needsUpdate = true;
  geo.instanceCount = count;
}

// ------------------------------------------------------------ readback
// Asynchronous pixel readback (WebGL2 PBO + fence): the GPU copies the tile
// into a buffer and the CPU maps it frames later, without a pipeline stall.
class Readback {
  constructor(gl, x, y) {
    this.gl = gl;
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, PER_TILE * 16, gl.STREAM_READ);
    gl.readPixels(x, y, TILE, TILE, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    this.data = null;
  }

  poll() {
    if (this.data || !this.sync) return this.data;
    const gl = this.gl;
    const st = gl.clientWaitSync(this.sync, 0, 0);
    if (st === gl.TIMEOUT_EXPIRED) return null;
    gl.deleteSync(this.sync);
    this.sync = null;
    if (st === gl.WAIT_FAILED) { this.dispose(); return null; }
    const out = new Float32Array(PER_TILE * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buf);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(this.buf);
    this.buf = null;
    this.data = out;
    return out;
  }

  dispose() {
    const gl = this.gl;
    if (this.sync) gl.deleteSync(this.sync);
    if (this.buf) gl.deleteBuffer(this.buf);
    this.sync = null;
    this.buf = null;
  }
}

// ------------------------------------------------------------ the forest
const _v = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _sX = new THREE.Vector3();
const _sY = new THREE.Vector3();
const _sC = new THREE.Vector3();
const _sP = new THREE.Vector3();
// clip [-1, 1] -> texture [0, 1] (uv and depth)
const _bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const _pv = new THREE.Matrix4();

export function createForestUniforms() {
  return {
    uTreeDensity: { value: 0 },
    uTreeH: { value: 0.2 },
    uTreeRanges: { value: new THREE.Vector4(2, 8, 40, 0.4) },
    uTreeWind: { value: 1 },
    uMetre: { value: 0.01 },      // world units per metre (1 / unitScale)
    uViewPos: { value: new THREE.Vector3() },
    // tree shadows (PlanetForest._renderShadows)
    uTreeShadowOn: { value: 0 },
    uShadowMat0: { value: new THREE.Matrix4() },
    uShadowMat1: { value: new THREE.Matrix4() },
    uShadowMap0: { value: null },
    uShadowMap1: { value: null },
    uShadowInfo: { value: new THREE.Vector4(1 / SHADOW_SIZE, 0, 0, 1) },
    uLeafCol: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(0.05, 0.12, 0.03)) },
    uBarkCol: { value: new THREE.Vector3(0.1, 0.07, 0.05) },
    uSpecies: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0.5, 0.6, 0, 0)) },
  };
}

export class PlanetForest {
  /**
   * @param {THREE.Scene} scene the planet's internal scene
   * @param {object} uniforms the planet's shared uniforms (with createForestUniforms())
   * @param {(dir: THREE.Vector3) => number} surfaceRadius CPU height sampler (tile bounds)
   */
  constructor(scene, uniforms, surfaceRadius) {
    this.uniforms = uniforms;
    this.surfaceRadius = surfaceRadius;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.config = {
      enabled: false, density: 0.9, height: 22, distance: 4000, unitScale: 100,
      leaf: [[0.2, 0.33, 0.12], [0.16, 0.34, 0.1], [0.12, 0.22, 0.12], [0.33, 0.42, 0.16]], bark: [0.32, 0.26, 0.2],
    };
    this.info = { tiles: 0, baked: 0, chunks: 0, meshes: 0, candidates: 0 };
    this._tiles = new Map();
    this._list = [];             // tiles in range (sorted by distance)
    this._listCam = new THREE.Vector3(Infinity, 0, 0);
    this._key = '';
    this._terrainKey = '';
    this._placeRT = null;
    this._free = { 8: [], 16: [], 32: [] };
    this._chunkData = new Float32Array(4 * 1024);
    this._meshData = SPECIES.map(() => new Float32Array(4 * 256));
    this._impostorEntry = null;
    this._impostorKey = '';
    this._octaves = 6;
    this._functions = NOISE_FUNCTIONS_GLSL;
    this._ready = false;
    this._busy = true;
    this._sortAge = 0;
    this._lastCam = new THREE.Vector3(Infinity, 0, 0);
    this._lastPV = new THREE.Matrix4();
    this._planeData = new Float32Array(16);
    this._lastVisible = false;
    this._lastChunks = 0;
    this._lastMeshes = 0;
    const { trees, leafTex, barkTex } = models();
    trees.forEach((t, i) => uniforms.uSpecies.value[i].set(t.bounds.centerY, t.bounds.radius, 0, 0));
    this.placeMat = new THREE.ShaderMaterial({
      name: 'pp.trees.place',
      uniforms: {
        ...uniforms,
        uTile: { value: new THREE.Vector4() },
        uSlot: { value: new THREE.Vector2() },
        uTileSeed: { value: 0 },
        uAccept: { value: 1 },
      },
      vertexShader: QUAD_VERTEX,
      fragmentShader: placeFragment(this._octaves, this._functions),
      depthTest: false,
      depthWrite: false,
    });
    this._placeScene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.placeMat);
    quad.frustumCulled = false;
    this._placeScene.add(quad);
    this._placeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const common = { ...uniforms, uPlaceTex: { value: null }, uFrames: { value: FRAMES }, uImpAlbedo: { value: null }, uImpNormal: { value: null }, uAtlasSize: { value: IMP_ATLAS }, uLeafTex: { value: leafTex }, uBarkTex: { value: barkTex }, uBakeMode: { value: 0 }, uBakeSpecies: { value: 0 } };
    this._common = common;
    this.impostorMat = new THREE.ShaderMaterial({
      name: 'pp.trees.impostor',
      uniforms: common,
      vertexShader: RENDER_PREFIX + HEMI_OCT_GLSL + TREE_IMPOSTOR_VERTEX,
      fragmentShader: RENDER_PREFIX + HEMI_OCT_GLSL + TREE_IMPOSTOR_FRAGMENT,
    });
    this.meshMat = new THREE.ShaderMaterial({
      name: 'pp.trees.mesh',
      uniforms: common,
      vertexShader: RENDER_PREFIX + TREE_MESH_VERTEX,
      fragmentShader: RENDER_PREFIX + TREE_MESH_FRAGMENT,
      side: THREE.DoubleSide,
    });
    this.impostors = new THREE.Mesh(chunkGeometry(), this.impostorMat);
    this.impostors.frustumCulled = false;
    // trees first: their depth rejects the (expensive) terrain behind them
    this.impostors.renderOrder = -1;
    this.group.add(this.impostors);

    // sun shadows: the impostors drawn from the sun into two depth maps
    this.shadowMat = new THREE.ShaderMaterial({
      name: 'pp.trees.shadow',
      defines: { TREE_SHADOW: 1 },
      uniforms: common,
      vertexShader: RENDER_PREFIX + HEMI_OCT_GLSL + TREE_IMPOSTOR_VERTEX,
      fragmentShader: RENDER_PREFIX + HEMI_OCT_GLSL + TREE_IMPOSTOR_FRAGMENT,
      colorWrite: false,
    });
    this._shadowScene = new THREE.Scene();
    this.shadowCasters = new THREE.Mesh(chunkGeometry(), this.shadowMat);
    this.shadowCasters.frustumCulled = false;
    this._shadowScene.add(this.shadowCasters);
    this._shadowCams = [0, 1].map(() => new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10));
    this._shadowRTs = null;
    this._shadowData = new Float32Array(4 * 1024);
    this._lastSun = new THREE.Vector3();
    this.meshes = trees.map((t) => {
      const g = new THREE.InstancedBufferGeometry();
      for (const [name, attr] of Object.entries(t.geometry.attributes)) g.setAttribute(name, attr);
      g.setIndex(t.geometry.index);
      g.instanceCount = 0;
      const m = new THREE.Mesh(g, this.meshMat);
      m.frustumCulled = false;
      m.renderOrder = -2;
      m.visible = false;
      this.group.add(m);
      return m;
    });
  }

  /** Programs a frame with trees draws with (warmed by PlanetRenderer). */
  get materials() { return [this.placeMat, this.impostorMat, this.meshMat, this.shadowMat]; }

  /** Tree parameters (from the planet's params). */
  configure(p) {
    const c = this.config;
    c.enabled = !!p.treesEnabled && p.treeDensity > 0;
    c.density = p.treeDensity;
    c.height = p.treeHeight;
    c.distance = p.treeDistance;
    c.unitScale = Math.max(p.unitScale, 1e-6);
    c.leaf = [p.colTreeLeaf, p.colTreeTropical, p.colTreeConifer, p.colTreePalm];
    c.bark = p.colTreeBark;
    const u = this.uniforms;
    const H = c.height / c.unitScale;
    u.uTreeDensity.value = c.enabled ? c.density : 0;
    u.uTreeH.value = H;
    u.uTreeWind.value = p.treeWind ?? 1;
    u.uMetre.value = 1 / c.unitScale;
    // mesh range, full-density range, max range, mesh fade band
    const maxR = Math.max(c.distance / c.unitScale, H * 10);
    u.uTreeRanges.value.set(H * 8, Math.min(H * 36, maxR), maxR, H * 1.5);
    c.leaf.forEach((col, i) => u.uLeafCol.value[i].set(...col.map(srgbToLinear)));
    u.uBarkCol.value.set(...c.bark.map(srgbToLinear));
  }

  /** Match the terrain program (graph terrains): the placement evaluates its height field. */
  setTerrain(material, program) {
    if (material === this._terrainMaterial && program === this._terrainProgram) return;
    this._terrainMaterial = material;
    this._terrainProgram = program;
    const functions = (program?.identityParams ? null : program)?.glsl ?? NOISE_FUNCTIONS_GLSL;
    const octaves = material.defines.OCTAVES;
    Object.assign(this.placeMat.uniforms, material.uniforms);
    if (functions === this._functions && octaves === this._octaves) return;
    this._functions = functions;
    this._octaves = octaves;
    this.placeMat.fragmentShader = placeFragment(octaves, functions);
    this.placeMat.needsUpdate = true;
    this._clearTiles();
  }

  _clearTiles() {
    this._busy = true;
    for (const t of this._tiles.values()) t.readback?.dispose();
    this._tiles.clear();
    this._list.length = 0;
    this._listCam.set(Infinity, 0, 0);
    // free slots per capacity (rows): { x, y, cap } in texels
    this._free = { 8: [], 16: [], 32: [] };
    if (this._placeRT) {
      for (const [a, b, cap] of SLOT_SPLIT) {
        for (let s = b - 1; s >= a; s--) {
          const x = (s % SLOT_COLS) * TILE, y = Math.floor(s / SLOT_COLS) * TILE;
          for (let q = TILE / cap - 1; q >= 0; q--) this._free[cap].push({ x, y: y + q * cap, cap });
        }
      }
    }
  }

  /**
   * Per frame, before the scene pass.
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Vector3} cam camera position (planet-local)
   * @param {THREE.Camera} camera planet-local camera (frustum)
   * @param {string} terrainKey what the height field depends on
   * @param {boolean} ready the forest programs have compiled
   */
  update(renderer, cam, camera, terrainKey, ready = true) {
    const c = this.config;
    const u = this.uniforms;
    this.group.visible = false;
    // (no trees drawn: no tree shadows either, unless the frame stands)
    const shadowWas = u.uTreeShadowOn.value;
    u.uTreeShadowOn.value = 0;
    this.info.chunks = 0;
    this.info.meshes = 0;
    this.info.ready = ready;
    if (!c.enabled || !ready || !renderer.capabilities.isWebGL2) return;
    const R = u.uRadius.value;
    const hs = u.uHeightScale.value;
    const paint = u.uPaintExtent?.value ?? 0;
    const H = u.uTreeH.value;
    const [meshR, fullR, maxR] = u.uTreeRanges.value.toArray();
    const camR = cam.length();
    const top = R + hs + paint;
    const altTop = Math.max(0, camR - top);
    if (altTop > maxR) return;

    // tile level: candidate spacing at most ~0.38 tree heights
    const spacing = H * 0.38;
    const L = Math.min(22, Math.max(3, Math.ceil(Math.log2((R * Math.PI / 2) / (TILE * spacing)))));
    const tileAng = (Math.PI / 2) / (1 << L);
    const actual = R * tileAng / TILE;
    this.placeMat.uniforms.uAccept.value = Math.min(1, (actual / spacing) ** 2);

    const key = `${terrainKey}|${L}|${u.uTreeDensity.value}|${H}|${u.uSeaLevel.value}|${paint}|${u.uPaintActive?.value}`;
    if (!this._placeRT) this._allocAtlas();
    if (key !== this._key) { this._key = key; this._clearTiles(); }
    this._ensureImpostors(renderer);

    // ---- tiles in range (re-listed when the camera has moved a little)
    const tileSize = R * tileAng;
    let relisted = false;
    if (this._listCam.distanceToSquared(cam) > (tileSize * 0.3) ** 2) {
      this._listCam.copy(cam);
      this._enumerate(cam, L, tileAng, maxR, R, top);
      relisted = true;
    }
    camera.updateMatrixWorld();
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // a still camera with nothing left to bake or read back: last frame's
    // instances stand
    u.uViewPos.value.copy(cam);
    if (!relisted && !this._busy && this._lastCam.equals(cam) && this._lastPV.equals(_pv) && this._lastSun.equals(u.uSunDir.value)) {
      this.group.visible = this._lastVisible;
      u.uTreeShadowOn.value = shadowWas;
      this.info.chunks = this._lastChunks;
      this.info.meshes = this._lastMeshes;
      return;
    }
    this._lastCam.copy(cam);
    this._lastPV.copy(_pv);
    this._lastSun.copy(u.uSunDir.value);
    const planes = _frustum.setFromProjectionMatrix(_pv).planes;
    const pl = this._planeData;
    for (let i = 0; i < 4; i++) {
      pl[i * 4] = planes[i].normal.x; pl[i * 4 + 1] = planes[i].normal.y;
      pl[i * 4 + 2] = planes[i].normal.z; pl[i * 4 + 3] = planes[i].constant;
    }

    // distances, visibility, rows wanted (plain arithmetic: thousands of tiles)
    const list = this._list;
    const cx = cam.x, cy = cam.y, cz = cam.z;
    const tileHalf = tileSize * 0.75;
    for (let n = 0; n < list.length; n++) {
      const t = list[n];
      // nearest point of the tile's column [rMin, rMax] (the camera is often
      // inside the relief band: then it is the distance over the ground)
      const cosT = (t.dir.x * cx + t.dir.y * cy + t.dir.z * cz) / camR;
      const rr = Math.min(Math.max(camR * cosT, t.rMin), t.rMax);
      const d2 = camR * camR + rr * rr - 2 * camR * rr * cosT;
      const dmin = Math.max(0, Math.sqrt(Math.max(d2, 0)) - tileHalf);
      t.dmin = dmin;
      let vis = true;
      for (let i = 0; i < 16; i += 4) {
        if (pl[i] * t.px + pl[i + 1] * t.py + pl[i + 2] * t.pz + pl[i + 3] < -t.rad) { vis = false; break; }
      }
      t.visible = vis;
      const k = fullR / Math.max(dmin, 1e-4);
      const keep = k >= 1 ? 1 : k * k;
      t.keep = keep;
      t.wantRows = dmin < meshR * 1.5 ? TILE : Math.min(TILE, 2 * Math.ceil((keep * PER_TILE + CHUNK) / (2 * TILE)));
    }
    // nearest first (re-sorted now and then: the order drifts slowly)
    if (relisted || ++this._sortAge > 15) {
      this._sortAge = 0;
      list.sort((a, b) => a.dmin - b.dmin);
    }

    // ---- CPU height bounds for the frustum test, then GPU bakes
    let bounds = BOUNDS_PER_FRAME;
    let busy = false;
    for (const t of list) {
      // far tiles keep the relief band (a looser frustum test costs little)
      if (t.dmin > fullR * 2.5) break;
      if (t.bounded) continue;
      if (bounds <= 0) { busy = true; break; }
      this._bound(t, tileAng);
      bounds--;
    }
    let rows = BAKE_ROWS_PER_FRAME;
    const prevTarget = renderer.getRenderTarget();
    // slot sizes that ran out this frame (every farther tile would fail too)
    const full = { 8: false, 16: false, 32: false };
    // visible tiles first, then the ones around (turning the camera)
    for (let pass = 0; pass < 2 && rows > 0; pass++) {
      for (const t of list) {
        if (rows <= 0) { busy = true; break; }
        if (t.rows >= t.wantRows || (pass === 0 && !t.visible) || (!t.visible && t.dmin > Math.max(meshR * 2, this._shadowR0()))) continue;
        if (!t.slot || t.slot.cap < t.wantRows) {
          const cap = SLOT_CAPS.find((c) => c >= t.wantRows);
          if (full[cap] || !this._allocSlot(t, cap)) { full[cap] = true; continue; }
        }
        const n = Math.min(t.wantRows - t.rows, rows);
        this._bake(renderer, t, t.rows, n);
        t.rows += n;
        rows -= n;
        if (t.readback) { t.readback.dispose(); t.readback = null; t.data = null; t.alive = null; }
      }
    }
    // near, fully baked tiles: read back for the meshes
    const gl = renderer.getContext();
    for (const t of list) {
      if (t.dmin > meshR * 1.2 || t.rows < TILE || t.readback) continue;
      renderer.setRenderTarget(this._placeRT);
      t.readback = new Readback(gl, t.sx, t.sy);
    }
    renderer.setRenderTarget(prevTarget);
    for (const t of list) {
      if (!t.readback || t.data) continue;
      const d = t.readback.poll();
      if (!d) { busy = true; continue; }
      t.data = d;
      // the live candidates only (the mesh pass loops over these)
      const alive = [];
      for (let k = 0; k < PER_TILE; k++) if (d[k * 4 + 3] >= 0.5) alive.push(k);
      t.alive = Int32Array.from(alive);
    }
    this._busy = busy;

    // ---- impostor chunks of the tiles in view
    let chunks = 0;
    let cd = this._chunkData;
    for (const t of list) {
      if (!t.visible || t.rows <= 0 || !t.slot) continue;
      const keep = t.keep;
      const n = Math.min(t.rows * TILE / CHUNK, Math.ceil(keep * PER_TILE / CHUNK + 0.5));
      if (cd.length < (chunks + n) * 4) {
        const next = new Float32Array(cd.length * 2 + n * 4);
        next.set(cd);
        cd = this._chunkData = next;
      }
      const near = t.data ? meshR : 0;
      for (let k = 0; k < n; k++) {
        cd[chunks * 4] = t.sx;
        cd[chunks * 4 + 1] = t.sy;
        cd[chunks * 4 + 2] = k * CHUNK;
        cd[chunks * 4 + 3] = near;
        chunks++;
      }
    }
    setInstances(this.impostors.geometry, 'iChunk', 4, cd, chunks);
    this.impostors.visible = chunks > 0;
    this.info.chunks = chunks;

    // ---- full trees near the camera (from the read-back tiles)
    const counts = [0, 0, 0, 0];
    const bounds4 = u.uSpecies.value;
    const meshR2 = meshR * meshR;
    for (const t of list) {
      if (!t.alive || t.dmin > meshR) continue;
      const d = t.data;
      for (const k of t.alive) {
        const x = d[k * 4], y = d[k * 4 + 1], z = d[k * 4 + 2], w = d[k * 4 + 3];
        const ex = x - cx, ey = y - cy, ez = z - cz;
        if (ex * ex + ey * ey + ez * ez > meshR2) continue;
        const packed = Math.round(w) - 1;
        const s = packed & 3;
        const size = H * (0.5 + ((packed >> 2) & 31) / 31 * 0.9);
        const b = bounds4[s];
        const inv = b.x * size / Math.sqrt(x * x + y * y + z * z);
        const sx = x + x * inv, sy = y + y * inv, sz = z + z * inv;
        const rad = b.y * size;
        let vis = true;
        for (let i = 0; i < 16; i += 4) {
          if (pl[i] * sx + pl[i + 1] * sy + pl[i + 2] * sz + pl[i + 3] < -rad) { vis = false; break; }
        }
        if (!vis) continue;
        let md = this._meshData[s];
        const at = counts[s]++;
        if (md.length < counts[s] * 4) {
          const next = new Float32Array(md.length * 2);
          next.set(md);
          md = this._meshData[s] = next;
        }
        md[at * 4] = d[k * 4];
        md[at * 4 + 1] = d[k * 4 + 1];
        md[at * 4 + 2] = d[k * 4 + 2];
        md[at * 4 + 3] = w;
      }
    }
    let meshes = 0;
    this.meshes.forEach((m, s) => {
      setInstances(m.geometry, 'iTree', 4, this._meshData[s], counts[s]);
      m.visible = counts[s] > 0;
      meshes += counts[s];
    });
    this.info.meshes = meshes;
    this.info.tiles = list.length;
    this.group.visible = chunks > 0 || meshes > 0;
    this._renderShadows(renderer, cam, list, H, fullR);
    this._lastVisible = this.group.visible;
    this._lastChunks = chunks;
    this._lastMeshes = meshes;
  }

  _shadowR0() { return Math.max(this.uniforms.uTreeRanges.value.x * 2.5, this.uniforms.uTreeH.value * 20); }

  // Two sun shadow maps centred under the camera (a near one at ~0.4 m
  // texels, a far one out to ~120 tree heights), snapped to their texel grid
  // so they do not crawl as the camera moves. The casters are the impostors
  // of every baked tile within reach, whatever the camera looks at.
  _renderShadows(renderer, cam, list, H, fullR) {
    const u = this.uniforms;
    const sun = u.uSunDir.value;
    const R = u.uRadius.value;
    const camR = cam.length();
    const up = _v.copy(cam).divideScalar(camR);
    // sun below the horizon here: no tree shadows
    if (sun.dot(up) < 0.03 || !this.group.visible) { u.uTreeShadowOn.value = 0; return; }
    if (!this._shadowRTs) {
      this._shadowRTs = [0, 1].map(() => {
        const rt = new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
          format: THREE.RedFormat, depthBuffer: true, generateMipmaps: false,
          minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
        });
        rt.depthTexture = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE, THREE.UnsignedIntType);
        return rt;
      });
      u.uShadowMap0.value = this._shadowRTs[0].depthTexture;
      u.uShadowMap1.value = this._shadowRTs[1].depthTexture;
    }
    const radii = [this._shadowR0(), Math.min(u.uTreeRanges.value.z, H * 120)];
    const ground = Math.min(camR, R + u.uSeaLevel.value * u.uHeightScale.value);
    // casters: every baked tile within the far cascade (no near cut), the
    // near cascade's own tiles first (it draws only those)
    let n = 0;
    let n0 = 0;
    let sd = this._shadowData;
    for (let pass = 0; pass < 2; pass++) {
    for (const t of list) {
      if (t.rows <= 0 || !t.slot) continue;
      const near = t.dmin <= radii[0] * 1.42 + H * 2;
      if (pass === 0 ? !near : (near || t.dmin > radii[1] + H * 2)) continue;
      const k = Math.min(t.rows * TILE / CHUNK, Math.ceil(t.keep * PER_TILE / CHUNK + 0.5));
      if (sd.length < (n + k) * 4) {
        const next = new Float32Array(sd.length * 2 + k * 4);
        next.set(sd);
        sd = this._shadowData = next;
      }
      for (let c = 0; c < k; c++) {
        sd[n * 4] = t.sx; sd[n * 4 + 1] = t.sy; sd[n * 4 + 2] = c * CHUNK; sd[n * 4 + 3] = 0;
        n++;
      }
    }
    if (pass === 0) n0 = n;
    }
    setInstances(this.shadowCasters.geometry, 'iChunk', 4, sd, n);
    if (!n) { u.uTreeShadowOn.value = 0; return; }
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    // light frame: X, Y across the sun direction
    const ref = Math.abs(sun.y) < 0.99 ? _sY.set(0, 1, 0) : _sY.set(1, 0, 0);
    const X = _sX.crossVectors(ref, sun).normalize();
    const Y = _sY.crossVectors(sun, X);
    const centre = _sC.copy(up).multiplyScalar(ground);
    for (let c = 0; c < 2; c++) {
      const r = radii[c];
      const cam2 = this._shadowCams[c];
      // snap the centre to the texel grid in light space
      const texel = (2 * r) / SHADOW_SIZE;
      const x = Math.round(centre.dot(X) / texel) * texel;
      const y = Math.round(centre.dot(Y) / texel) * texel;
      const z = centre.dot(sun);
      const depth = r * 2 + u.uHeightScale.value + H * 4;
      _sP.copy(X).multiplyScalar(x).addScaledVector(Y, y).addScaledVector(sun, z + depth);
      cam2.left = -r; cam2.right = r; cam2.top = r; cam2.bottom = -r;
      cam2.near = 0.01; cam2.far = depth * 2;
      cam2.updateProjectionMatrix();
      cam2.matrixAutoUpdate = false;
      cam2.matrixWorld.makeBasis(X, Y, sun).setPosition(_sP);
      cam2.matrixWorldInverse.copy(cam2.matrixWorld).invert();
      const rt = this._shadowRTs[c];
      this.shadowCasters.geometry.instanceCount = c === 0 ? n0 : n;
      renderer.setRenderTarget(rt);
      renderer.clear(false, true, false);
      renderer.render(this._shadowScene, cam2);
      (c === 0 ? u.uShadowMat0 : u.uShadowMat1).value
        .multiplyMatrices(cam2.projectionMatrix, cam2.matrixWorldInverse).premultiply(_bias);
      if (c === 0) u.uShadowInfo.value.y = texel; else { u.uShadowInfo.value.z = texel; u.uShadowInfo.value.w = r; }
    }
    renderer.autoClear = prevAuto;
    renderer.setRenderTarget(prevTarget);
    u.uTreeShadowOn.value = 1;
  }

  _allocAtlas() {
    // 1024 x 2048 RGBA32F (32 MB): 768 full, 1024 half and 3072 quarter slots
    this._placeRT = new THREE.WebGLRenderTarget(SLOT_COLS * TILE, 2048, {
      type: THREE.FloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
    this._common.uPlaceTex.value = this._placeRT.texture;
    this._clearTiles();
  }

  _ensureImpostors(renderer) {
    const c = this.config;
    const key = JSON.stringify([c.leaf, c.bark]);
    if (key === this._impostorKey && this._impostorEntry) return;
    const next = bakeImpostors(renderer, key, this.uniforms);
    releaseImpostors(this._impostorEntry);
    this._impostorEntry = next;
    this._impostorKey = key;
    this._common.uImpAlbedo.value = next.albedo.texture;
    this._common.uImpNormal.value = next.normal.texture;
  }

  // the tiles within range of the camera, on every cube face it reaches
  _enumerate(cam, L, tileAng, maxR, R, top) {
    const camR = cam.length();
    const alt = Math.max(0, camR - top);
    const rho = Math.sqrt(Math.max(maxR * maxR - alt * alt, 0)) / R;   // ground range (radians)
    const c = _v.copy(cam).normalize();
    const N = 1 << L;
    const seen = new Set();
    const list = [];
    const tileHalf = tileAng * 0.75;
    const dir = new THREE.Vector3();
    for (let f = 0; f < 6; f++) {
      const n = FACE_N[f], uu = FACE_U[f], vv = FACE_V[f];
      const cn = c.x * n[0] + c.y * n[1] + c.z * n[2];
      if (cn <= 0.05) continue;
      if (Math.acos(Math.min(1, cn)) > 0.9554 + rho) continue;
      const ac = Math.atan2(c.x * uu[0] + c.y * uu[1] + c.z * uu[2], cn);
      const bc = Math.atan2(c.x * vv[0] + c.y * vv[1] + c.z * vv[2], cn);
      const w = rho * 1.6 + tileAng;
      const q = Math.PI / 4;
      const i0 = Math.max(0, Math.floor((ac - w + q) / tileAng)), i1 = Math.min(N - 1, Math.floor((ac + w + q) / tileAng));
      const j0 = Math.max(0, Math.floor((bc - w + q) / tileAng)), j1 = Math.min(N - 1, Math.floor((bc + w + q) / tileAng));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const a0 = -q + i * tileAng, b0 = -q + j * tileAng;
          faceDir(f, a0 + tileAng * 0.5, b0 + tileAng * 0.5, dir);
          const ang = Math.acos(Math.min(1, dir.dot(c)));
          if (ang - tileHalf > rho) continue;
          const key = `${f}:${i}:${j}`;
          seen.add(key);
          let t = this._tiles.get(key);
          if (!t) {
            t = {
              key, face: f, i, j, a0, b0, dir: dir.clone(), slot: null, sx: 0, sy: 0, rows: 0, wantRows: 0,
              rMin: R - (this.uniforms.uPaintExtent?.value ?? 0), rMax: top, bounded: false,
              readback: null, data: null, alive: null, dmin: 0, keep: 1, visible: false,
              px: 0, py: 0, pz: 0, reach: 0, rad: 0,
              seed: ((i * 73856093) ^ (j * 19349663) ^ (f * 83492791)) % 9973,
            };
            this._place(t, tileAng);
            this._tiles.set(key, t);
          }
          list.push(t);
        }
      }
    }
    // forget tiles that left the range (their slots return to the pool)
    for (const [key, t] of this._tiles) {
      if (seen.has(key)) continue;
      this._freeTile(t);
      this._tiles.delete(key);
    }
    this._list = list;
  }

  _bound(t, tileAng) {
    // the tile's ground height range (5 samples + slack for what lies between)
    let lo = Infinity, hi = -Infinity;
    const d = new THREE.Vector3();
    for (const [x, y] of [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]]) {
      faceDir(t.face, t.a0 + x * tileAng, t.b0 + y * tileAng, d);
      const r = this.surfaceRadius(d);
      lo = Math.min(lo, r); hi = Math.max(hi, r);
    }
    const R = this.uniforms.uRadius.value;
    const slack = (hi - lo) * 0.5 + R * tileAng * 0.08;
    t.rMin = lo - slack;
    t.rMax = hi + slack + this.uniforms.uTreeH.value * 1.5;
    t.bounded = true;
    this._place(t, tileAng);
  }

  // the tile's bounding sphere (frustum) and its reach (nearest distance)
  _place(t, tileAng) {
    const half = this.uniforms.uRadius.value * tileAng * 0.75;
    const rc = 0.5 * (t.rMin + t.rMax);
    const span = 0.5 * (t.rMax - t.rMin);
    t.px = t.dir.x * rc; t.py = t.dir.y * rc; t.pz = t.dir.z * rc;
    t.reach = half + span;
    t.rad = Math.sqrt(half * half + (span + this.uniforms.uTreeH.value * 1.5) ** 2);
  }

  // a slot of `cap` rows or more (a tile that outgrew its slot moves and
  // re-bakes); when none is free, the farthest tile holding one gives it up
  // if it is farther than this one
  _allocSlot(t, cap) {
    if (t.slot) this._freeTile(t);
    let slot = null;
    for (const c of SLOT_CAPS) if (c >= cap && this._free[c].length) { slot = this._free[c].pop(); break; }
    if (!slot) {
      let worst = null;
      for (const o of this._list) {
        if (o.slot && o.slot.cap >= cap && o !== t && (!worst || o.dmin > worst.dmin)) worst = o;
      }
      if (!worst || worst.dmin <= t.dmin) return false;
      slot = worst.slot;
      this._freeTile(worst);
      this._free[slot.cap].pop();
    }
    t.slot = slot;
    t.sx = slot.x;
    t.sy = slot.y;
    t.rows = 0;
    return true;
  }

  _freeTile(t) {
    if (t.slot) this._free[t.slot.cap].push(t.slot);
    t.slot = null;
    t.rows = 0;
    t.readback?.dispose();
    t.readback = null;
    t.data = null;
    t.alive = null;
  }

  _bake(renderer, t, row0, rows) {
    const m = this.placeMat.uniforms;
    m.uTile.value.set(t.a0, t.b0, (Math.PI / 2) / this._tileCount(), t.face);
    m.uSlot.value.set(t.sx, t.sy);
    m.uTileSeed.value = t.seed;
    const rt = this._placeRT;
    rt.viewport.set(t.sx, t.sy + row0, TILE, rows);
    rt.scissor.copy(rt.viewport);
    rt.scissorTest = true;
    renderer.setRenderTarget(rt);
    renderer.render(this._placeScene, this._placeCam);
    rt.scissorTest = false;
    this.info.baked += rows * TILE;
  }

  _tileCount() {
    // tiles per face side at the current level (from the key's spacing)
    const u = this.uniforms;
    const R = u.uRadius.value;
    const spacing = u.uTreeH.value * 0.38;
    const L = Math.min(22, Math.max(3, Math.ceil(Math.log2((R * Math.PI / 2) / (TILE * spacing)))));
    return 1 << L;
  }

  dispose() {
    this._clearTiles();
    this._placeRT?.dispose();
    releaseImpostors(this._impostorEntry);
    this._impostorEntry = null;
    this.placeMat.dispose();
    this.impostorMat.dispose();
    this.meshMat.dispose();
    this.shadowMat.dispose();
    this.impostors.geometry.dispose();
    this.shadowCasters.geometry.dispose();
    for (const rt of this._shadowRTs ?? []) { rt.depthTexture.dispose(); rt.dispose(); }
    this.uniforms.uTreeShadowOn.value = 0;
    for (const m of this.meshes) m.geometry.dispose();
    this._placeScene.children[0].geometry.dispose();
    this.group.removeFromParent();
  }
}
