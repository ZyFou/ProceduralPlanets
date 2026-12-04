# Addons

Some features are **addons**: they are not part of the initial download and
cost nothing until a planet needs them. The core fetches them on its own
with a dynamic `import()`; the browser caches the chunk like any other script.

| Addon | What it adds | When it loads |
| --- | --- | --- |
| `trees` | Forest rendering: full trees near the camera, impostors farther out, tree shadows (~23 KB gzipped, plus ~0.3 s of model and texture generation, done in short slices) | The first time the camera nears a terrestrial planet with `treesEnabled` (within 4x the tree draw distance) |

The terrain's forest-floor shading is in the core, so a planet with trees
looks the same from orbit before and after the addon arrives.

## Loading ahead of time

```js
// all addons this planet's params ask for, now
await planet.loadAddons();

// or one addon by name
import { loadAddon } from 'procedural-planets';
await loadAddon('trees');
```

## Bundling an addon eagerly

To ship an addon in your main bundle instead of a separate chunk:

```js
import { registerAddon } from 'procedural-planets';
import { TreesAddon } from 'procedural-planets/addons/trees';

registerAddon(TreesAddon);
```

## Switching an addon off

```js
import { setAddonEnabled } from 'procedural-planets';

setAddonEnabled('trees', false);   // never fetched; planets draw no trees
setAddonEnabled('trees', true);    // back on (fetched again when needed)
```

Switching an addon off does not change any planet's params: a planet saved
with `treesEnabled: true` still has its trees when the addon is back on.

## Loading state (for a UI)

```js
import { addonStatus, onAddonChange } from 'procedural-planets';

addonStatus('trees');   // 'idle' | 'loading' | 'ready' | 'error'
const off = onAddonChange((name, status) => console.log(name, status));
```

`loadAddon` shares one promise per addon, and a failed load can be retried
by calling it again.
