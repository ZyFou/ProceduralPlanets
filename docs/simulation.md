# Simulated terrain

A third source for a terrestrial planet's relief, next to the noise terrain
(`procedural`) and the node graph (`nodes`): a **simulation** of the planet's
history. Tectonic plates drift, collide and rift for hundreds of millions of
years; rivers then carve the relief; winds and rain set the climate and the
biomes. The simulation is slow (seconds) and runs once. Its result is a set
of maps, the **bake**: a planet drawn from a bake loads as fast as any other.
Every function and type is listed in the
[API reference](api.md#simulated-terrain).

```js
import { Planet, simulatePlanet, SIM_SEA_LEVEL } from 'procedural-planets';

const { bake, encoded } = await simulatePlanet({ seed: 42, plates: 12, duration: 600 });

const planet = new Planet({
  seaLevel: SIM_SEA_LEVEL,
  terrain: { mode: 'simulated' },
  simulation: bake,
});
scene.add(planet);

// later: store `encoded` (a Uint8Array, about 1 MB) and skip the simulation
const again = new Planet({ seaLevel: SIM_SEA_LEVEL, terrain: { mode: 'simulated' }, simulation: encoded });
```

## Settings

| Key | Default | Range | Meaning |
|---|---|---|---|
| `seed` | `1337` | integer | Everything derives from it: equal settings give the same planet. |
| `plates` | `12` | 4 – 24 | Tectonic plates at the start. Plates merge and rift along the way. |
| `duration` | `600` | 50 – 3000 | Simulated time, in million years. |
| `land` | `0.3` | 0.08 – 0.7 | Share of the surface above the sea (the sea level follows the crust). |
| `plateSpeed` | `1` | 0.3 – 2.5 | 1 = Earth's plates, a few centimetres a year. |
| `erosion` | `1` | 0 – 2.5 | How hard rivers and weather wear the relief down. |
| `temperature` | `0` | −25 – 25 | Global offset, degrees C (Earth = 0). |
| `rainfall` | `1` | 0.2 – 2.5 | 1 = Earth's mean precipitation. |
| `quality` | `'standard'` | `draft`, `standard`, `high` | Resolution of the plates and of the maps (512×256, 1024×512, 2048×1024). |

`normalizeSimSettings(input)` completes and clamps a settings object;
`simulationKey(input)` is the identity of its result (use it as a cache key).

## What is simulated

1. **Plates.** Rigid plates carry their crust around the sphere. Where they
   part, new ocean floor forms and sinks as it ages (mid-ocean ridges, abyssal
   plains). Where they meet, ocean floor dives under the other plate: a
   trench, and a volcanic arc or a cordillera above it. Continents are too
   light to sink: they collide into high ranges, then weld into one plate.
   Large continents eventually rift apart. Hotspots leave island chains.
2. **Relief.** The crust is refined to the maps' resolution, then rivers cut
   it: rain is routed downhill to the sea (lakes fill and overflow) and the
   stream power law carves valleys, while the crust keeps rising.
3. **Climate.** Temperature from the latitude, the altitude and the distance
   to the sea; three wind belts per hemisphere carry moisture from warm seas
   inland; windward slopes get the rain, their lee a rain shadow.
4. **Biomes** follow from temperature and rain: the surface shader reads the
   simulated climate instead of deriving one from the latitude, so deserts,
   forests, ice sheets and tree cover land where the simulation put them.

## Running a simulation

`simulatePlanet(settings, options)` runs on the calling thread in short
slices, so the page stays responsive:

```js
const controller = new AbortController();
const result = await simulatePlanet(settings, {
  onProgress: ({ phase, progress, t }) => bar.value = progress,   // t: million years
  onFrame: (frame) => planet.setSimulation(frame),                // watch the planet form
  signal: controller.signal,                                      // resolves null when aborted
});
if (result) planet.setSimulation(result.bake);
```

For no main-thread cost at all, drain the generator in a Web Worker. The
`procedural-planets/simulation` entry point holds the simulation alone (no
three.js, no engine, no DOM), so the worker stays small; it also runs in
Node.js, to simulate planets ahead of time:

```js
// worker.js
import { runSimulation } from 'procedural-planets/simulation';
onmessage = ({ data }) => {
  for (const event of runSimulation(data)) postMessage(event);
};
```

Events are `{ type: 'progress', phase, progress, t }`, `{ type: 'frame',
frame }` (the keyframes of the timeline, at the plate grid's resolution) and
finally `{ type: 'done', bake, encoded, events }`.

## Frames and bakes

A frame is a set of latitude / longitude maps (row 0 at the south pole,
column 0 at longitude −180°):

| Field | Type | Content |
|---|---|---|
| `elevation` | `Int16Array` | km × 2000, sea level at 0 |
| `ruggedness` | `Uint8Array` | how folded the crust is (scales the relief below the maps' resolution) |
| `climate` | `Uint8Array` RGBA | sea-level temperature, moisture index, continentality, river strength |
| `precip` | `Uint8Array` | precipitation, square-root coded |
| `plates`, `boundaries` | `Uint8Array` | plate id; 0 none, 1 convergent, 2 divergent, 3 transform |
| `rivers` | `Float32Array` | bakes only: the river network, 8 values per reach (see below) |
| `stats` | object | `land`, `ice`, `peak`, `deep`, `meanTemp`, `landRain`, `plates` |

The bake is the last frame at full resolution, with `key`, `settings` and
`events` (collisions, rifts). `encodeSimBake(bake)` compresses it to one
`Uint8Array`; `decodeSimBake(bytes)` restores it. `frameBiomes(frame)` gives
a biome id per texel (an index into `SIM_BIOMES`).

The rivers of a bake are curves, not texels: every cell that gathers enough
water gives one reach, a quadratic Bézier on the sphere (longitude and
latitude in radians of its upstream end, of its control point and of its
downstream end, then its strength from 0 to 1 at both ends). Reaches meet end
to end with the same tangent, so a river is one smooth line.
`riverSegments(bake.rivers)` flattens them into straight pieces in degrees,
for a map or your own geometry.

## On the planet

- `planet.setSimulation(data)` takes a bake, its encoded bytes, a keyframe or
  `null`. Maps are swapped in place: no shader is recompiled, so keyframes
  can be played back as an animation.
- `terrain: { mode: 'simulated', simulation: { ...settings, key } }` records
  where the maps came from. The maps themselves are **not** part of
  `planet.serialize()`: keep the encoded bake next to the JSON, or simulate
  again from the settings.
- Rivers are drawn as water: a ribbon that follows the curves exactly at any
  zoom, with shoals along the banks, sun glint, a bed cut into the relief,
  small meanders and no trees in the stream. `riverWidth` scales them
  (1 = to the simulation's scale, 0 = no rivers).
- `biomeNatural` (0 – 1) grades the biome colours into one another, thins the
  vegetation with drought and altitude, varies the deserts and drops the
  foam line around distant coasts. The studio turns it on with the simulated
  mode.
- Set `seaLevel` to `SIM_SEA_LEVEL` (0.4): the maps place the sea there.
  The relief is to scale (15 km per unit of height): a `waterClarity` around
  0.02 keeps continental shelves from showing through.
- `octaves`, `persistence` and `lacunarity` shape the relief finer than the
  maps (a ridged fractal, strong on folded crust, faint on plains). The
  noise parameters of the procedural terrain are not used.
- Everything else works as on any planet: water, clouds, atmosphere, trees,
  paint layers, `bakePlanet`, the surface walk.

## Saving and loading

A simulated planet is two things: its JSON (parameters, and the simulation's
settings in `terrain.simulation`) and its maps. Store the maps as a file
next to the JSON. The studio does the same: the download button of
**Terrain → Simulated** saves them as a `.ppsim` file, the bytes
`encodeSimBake()` gives and `setSimulation()` takes.

```js
import { Planet, encodeSimBake, simulatePlanet } from 'procedural-planets';

// save: the planet's JSON and, next to it, its maps
const json = JSON.stringify(planet.serialize());
const bytes = encodeSimBake(planet.simulation);

// load
const maps = await (await fetch('planet.ppsim')).arrayBuffer();
const restored = Planet.fromJSON(json, { simulation: maps });

// no maps at hand: the settings give the same planet again
const { bake } = await simulatePlanet(restored.terrain.simulation);
restored.setSimulation(bake);
```

A planet in `simulated` mode without maps is drawn as an empty ocean world
until `setSimulation()` is called.

## Limits

- The result depends on floating-point details of the JavaScript engine's
  math functions: the same settings can give a different planet in another
  browser. Ship the encoded bake when the exact planet matters.
- The climate is a mean annual one: no seasons, no ocean currents.
- Clouds and weather systems are not driven by the simulated climate.
