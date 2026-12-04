// procedural-planets/addons/trees — the trees addon, for an eager install:
//
//   import { registerAddon } from 'procedural-planets';
//   import { TreesAddon } from 'procedural-planets/addons/trees';
//   registerAddon(TreesAddon);
//
// Without this, the core fetches the same module on its own the first time
// a planet with trees is approached.
export { TreesAddon } from '../../engine/forest/treesAddon.js';
