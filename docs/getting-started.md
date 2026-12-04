# Getting started

## Requirements

- **three.js ≥ 0.160** as a peer dependency. The package uses your copy of three, so there is never a second instance.
- **WebGL2.** Every current browser supports it. `PlanetRenderer` throws on a WebGL1 context.
- **An ES module environment**, with a bundler (Vite, webpack, esbuild…) or an import map.
- **TypeScript (optional):** the declarations ship with the package. Add `@types/three` for three's own types.

```sh
npm install procedural-planets three
```

Without a bundler, use an import map:

```html
<script type="importmap">
{ "imports": {
  "three": "https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js",
  "three/examples/jsm/": "https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/",
  "fflate": "https://cdn.jsdelivr.net/npm/fflate@0.8.3/esm/browser.js",
  "procedural-planets": "https://cdn.jsdelivr.net/npm/procedural-planets/dist/lib/procedural-planets.js",
  "procedural-planets/export": "https://cdn.jsdelivr.net/npm/procedural-planets/dist/lib/export.js"
} }
</script>
```

## Three ways to use it

| | What you get | Cost | Use it for |
|---|---|---|---|
| **`Planet` + `PlanetRenderer`** | The full live render (LOD terrain, ocean, volumetric clouds, scattering, gas giant flow, star corona), composited into *your* frame with correct occlusion | A few GPU passes per visible planet | Hero planets, anything the camera gets close to |
| **`PlanetViewer`** | A ready-made canvas with a camera, orbit controls, a starfield and one planet | Same as above | A planet on a web page, previews, configurators |
| **`bakePlanet()`** | Plain `THREE.Mesh`es with baked textures and `MeshStandardMaterial`, lit by your lights | Baked once, then a normal draw call | Distant planets, many planets, mobile, glTF export |

The first two share the same `Planet` object and the same parameters. The baked
tier uses them too: bake any `Planet`, or pass the same options.

## Your first planet in an existing scene

```js
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Planet, PlanetRenderer } from 'procedural-planets';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 1, 1e6);
camera.position.set(0, 1200, 6000);
const controls = new OrbitControls(camera, renderer.domElement);

// 1. create a planet. Every option except type / preset / lightSource /
//    params / starShader is a parameter (see parameters.md).
const planet = new Planet({ preset: 'terran', seed: 1234, radius: 2000 });
scene.add(planet);

// 2. one PlanetRenderer per WebGLRenderer
const planets = new PlanetRenderer(renderer);

// optional: compile the (large) shaders up front instead of on the first frame
await planets.compile(planet, camera);

renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);   // 3. your scene...
  planets.render(scene, camera);    // 4. ...then the planets on top
});
```

That's all the integration there is: `planets.render()` finds every visible
`Planet` in the scene, culls the ones off screen, and composites the rest over
what `renderer.render()` drew. It depth-tests against your depth buffer and
writes the planet surfaces into it.

## Creating planets

```js
new Planet();                                    // terran defaults
new Planet({ preset: 'mars' });                  // body type comes from the preset
new Planet({ type: 'gas', preset: 'ringed' });   // explicit type (must match the preset)
new Planet({ type: 'star', starTemperature: 3500, radius: 4000 });
new Planet({ preset: 'desert', seed: 7, seaLevel: 0.25, colSand: '#e8c896' });
new Planet({ params: savedParams });             // a whole parameter object
```

- **Types**: `'terrestrial'` (the default), `'gas'`, `'star'`.
- **Presets**: see [presets.md](presets.md), or call `listPresets()` at runtime.
- **Seed**: any integer. The same seed and parameters always give the same planet.
- **Colours**: sRGB, as `[r, g, b]` in 0–1, `'#rrggbb'`, `0xrrggbb` or a `THREE.Color`.
- **Unknown keys and values of the wrong type** are skipped with a console warning, never silently used.

## Changing a planet

```js
planet.set({ cloudCoverage: 0.7, atmoStrength: 1.3 });   // live, next frame
planet.set('radius', 3500);
planet.get('seaLevel');
planet.applyPreset('ice');          // switch look (and type, for a gas / star preset)
planet.randomizeSeed();
```

Almost every parameter is a uniform, so changing one is free. The three
*structural* keys (`octaves`, `chunkRes`, `maxDepth`) rebuild the terrain LOD
world instead.

### Clouds V2

`cloudModel: 'v2'` swaps the classic cloud renderer for billowy weather-map
cumulus: cauliflower cells with domed tops, flat bases and eroded fringes,
lit with a multiple-scattering fit. The planet's weather (coverage, fronts,
storms, hurricanes, rain, lightning) still decides where the sky is cloudy;
V2 shapes the clouds themselves, and their ground shadows match them.
`cloudCellSize` sets the size of the cells and formations, `cloudDetailScale`
the billows inside them.

```js
planet.set({ cloudModel: 'v2', cloudCoverage: 0.55, cloudCellSize: 1.5 });
```

V2 bakes two small 3D noise volumes (about 19 MB of GPU memory, shared by
every V2 planet) on first use, and its cloud pass costs roughly 1.3 to 3 times
the classic one at the same `cloudQuality`.

### Erosion and Earth-like biomes

`erosion` cuts a drainage network into the slopes: channels that run
downhill, more and deeper on steeper ground, with smaller gullies branching
off and feeding the larger ones; the channels are darker and moister than
the worn ribs between them. It changes the shading only (normals and
albedo), appears as the camera gets closer and leaves flat ground alone, so
its cost stays small. `erosion: 0` turns it off.

The mountain ranges are ridged only at their broad scales (main crests and
spurs, slightly rounded) and rough at the fine ones, and follow only part of
the continents' domain warp: no crescent creases or long parallel streaks up
close. Bare rock gets creased crags.

`biomeVariety` adds Earth's regional biomes on top of the temperature x
moisture grid: temperate rainforest (cool, very wet), red rock desert (hot,
dry uplands), salt pans (the driest, flattest interior lowlands), wetlands
(wet, flat ground by the sea) and alpine meadows (above the tree line).
Their colours are `bioRainforest`, `bioRockDesert`, `bioSaltFlat`,
`bioWetland` and `bioAlpine`; the stylized presets set their own.

```js
planet.set({ erosion: 0.7, biomeVariety: 1 });
```

### Trees and scale

Terrestrial planets grow forests where their climate allows: broadleaf
trees in temperate regions, tropical hardwoods where it is hot and wet,
conifers in the cold and up toward the tree line, palms along warm coasts.
Trees are placed on the GPU from the terrain's own height and climate, so
they follow every terrain edit, node graph and painted height. Full trees
are drawn near the camera; farther out they become impostors (baked
pictures of the same trees from 64 directions) that thin out with distance,
and the ground under the forest takes the canopy's colour so the forest
carries on to the horizon. Impostors are drawn at their baked depth, so
neighbouring crowns intersect like volumes, and the trees cast sun shadows
(two shadow maps around the camera) on the ground and on each other. Only the tiles in view are drawn, and a still
camera costs almost nothing on the CPU.

```js
planet.set({ treeDensity: 1, treeHeight: 25, treeDistance: 6000 });
planet.set({ treesEnabled: false });   // bare planet
```

The trees are an [addon](addons.md): their code and models are fetched the
first time the camera nears a planet with trees (`await planet.loadAddons()`
loads them ahead of time).

`unitScale` is the size of a world unit in metres (100 by default: a
planet of radius 2000 units is 200 km in radius with 8 km of relief). It sizes the trees
(`treeHeight` and `treeDistance` are in metres), the surf and caustics in
shallow water and the surface walk, which stands at eye height (1.7 m) and
walks at 6 m/s. The foliage colours are `colTreeLeaf`, `colTreeTropical`,
`colTreeConifer`, `colTreePalm` and `colTreeBark`.

## Lighting

A planet is lit by one sun. Set its direction with `lightSource`:

```js
earth.lightSource = sun;                           // a Planet star, a THREE light, any Object3D
earth.lightSource = new THREE.Vector3(1, 0.2, 0);  // a world-space direction toward the sun
earth.lightSource = null;                          // use the sunAzimuth / sunElevation params (planet-local)
```

For a `DirectionalLight` or `SpotLight` the direction is target → position,
as three uses it. For any other object it is planet → object.

## Time

By default, `PlanetRenderer` advances every planet's clock by the real frame
time. That clock drives waves, cloud drift, gas giant flow and the star
surface. For a deterministic timeline:

```js
const planets = new PlanetRenderer(renderer, { autoUpdate: false });
planets.render(scene, camera, { delta: 1 / 60 });   // explicit step
planet.time = 12.5;                                  // or set the clocks directly
```

## Next steps

- [Embedding guide](embedding.md): render order, transparency, post-processing, scale, many planets, performance.
- [API reference](api.md)
- [Examples](../examples/): run `npm run dev` in the repository and open `/examples/`.
