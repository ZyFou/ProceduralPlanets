// Type declarations for procedural-planets/addons/trees.
import type { Addon } from '../index';

/**
 * The trees addon (forest rendering). The core loads it on its own when a
 * planet with trees is approached; import it from here to put it in your
 * main bundle instead, then `registerAddon(TreesAddon)`.
 */
export const TreesAddon: Addon & { readonly name: 'trees' };
