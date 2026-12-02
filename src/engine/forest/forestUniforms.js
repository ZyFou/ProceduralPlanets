import * as THREE from 'three';

// ============================================================================
// Forest uniforms and parameters: the CORE share of the trees.
//
// The terrain shades its forest floor from these uniforms (tree cover,
// canopy colour, tree shadows) whether or not the trees addon is loaded, so
// a planet looks the same from orbit before and after the addon arrives.
// PlanetForest (the addon) draws the trees themselves from the same values.
// ============================================================================

export const SHADOW_SIZE = 2048;        // tree shadow map (per cascade)

const srgbToLinear = (c) => Math.pow(Math.max(c, 0), 2.2);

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

/** The tree settings from a planet's params. */
export function forestConfig(p) {
  return {
    enabled: !!p.treesEnabled && p.treeDensity > 0,
    density: p.treeDensity,
    height: p.treeHeight,
    distance: p.treeDistance,
    unitScale: Math.max(p.unitScale, 1e-6),
    wind: p.treeWind ?? 1,
    leaf: [p.colTreeLeaf, p.colTreeTropical, p.colTreeConifer, p.colTreePalm],
    bark: p.colTreeBark,
  };
}

/** Write a forestConfig() into the shared uniforms. */
export function applyForestUniforms(u, c) {
  const H = c.height / c.unitScale;
  u.uTreeDensity.value = c.enabled ? c.density : 0;
  u.uTreeH.value = H;
  u.uTreeWind.value = c.wind;
  u.uMetre.value = 1 / c.unitScale;
  // mesh range, full-density range, max range, mesh fade band
  const maxR = Math.max(c.distance / c.unitScale, H * 10);
  u.uTreeRanges.value.set(H * 8, Math.min(H * 36, maxR), maxR, H * 1.5);
  c.leaf.forEach((col, i) => u.uLeafCol.value[i].set(...col.map(srgbToLinear)));
  u.uBarkCol.value.set(...c.bark.map(srgbToLinear));
}

/**
 * Whether a camera (planet-local) is within `margin` times the tree draw
 * distance of the highest ground: the trees addon is fetched on the way down
 * so it is ready before the first trees would be drawn.
 */
export function forestInReach(u, cam, margin = 1) {
  const top = u.uRadius.value + u.uHeightScale.value + (u.uPaintExtent?.value ?? 0);
  return cam.length() - top <= u.uTreeRanges.value.z * margin;
}
