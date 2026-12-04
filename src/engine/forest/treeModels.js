import * as THREE from 'three';

// ============================================================================
// Procedural tree models. Everything is built in units of the tree's height
// (H = 1) and scaled per instance at draw time.
//
// One geometry per species, one draw for bark and leaves:
//   position, normal, uv
//   aLeaf     1 = foliage card (alpha-tested leaf atlas), 0 = bark
//   aAO       ambient occlusion: depth inside the crown, low branches
//   aCanopy   foliage: the crown's outward normal at the card (cards are
//             lit mostly with it: the crown reads as one leafy volume
//             instead of hundreds of flat sprites); bark: its own normal
//   aWind     sway weight (0 at the root, 1 at the leaf tips)
//
// Textures (generated here, no image assets):
//   leaf atlas 2 x 2 cells: broadleaf spray, tropical leaves, conifer
//     needles, palm frond. Neutral green-grey: the species colour is
//     applied in the shader, so a palette change needs no re-bake
//   bark: vertical fissures, neutral grey-brown
// ============================================================================

export const SPECIES = ['broadleaf', 'tropical', 'conifer', 'palm'];

// ---------------------------------------------------------------- random
function rng(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------- builder
class TreeBuilder {
  constructor() {
    this.pos = []; this.nrm = []; this.uv = []; this.leaf = [];
    this.ao = []; this.can = []; this.wind = []; this.idx = [];
  }

  vert(p, n, u, v, leaf, ao, c, wind) {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.leaf.push(leaf);
    this.ao.push(ao);
    this.can.push(c.x, c.y, c.z);
    this.wind.push(wind);
    return this.pos.length / 3 - 1;
  }

  // Generalised cylinder along a polyline of { p: Vector3, r } with
  // parallel-transported frames (no twist). v runs along the length in
  // units of the base circumference so the bark keeps its aspect.
  tube(path, segs, { ao = (t) => 1, wind = (p) => 0, uvScale = 1, cap = false } = {}) {
    const n = path.length;
    const tang = path.map((pt, i) => {
      const a = path[Math.max(0, i - 1)].p, b = path[Math.min(n - 1, i + 1)].p;
      return b.clone().sub(a).normalize();
    });
    let normal = new THREE.Vector3(0, 0, 1);
    if (Math.abs(tang[0].z) > 0.9) normal.set(1, 0, 0);
    normal.sub(tang[0].clone().multiplyScalar(normal.dot(tang[0]))).normalize();
    const circ = Math.max(2 * Math.PI * path[0].r, 1e-4);
    let along = 0;
    const rings = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        // parallel transport
        const axis = new THREE.Vector3().crossVectors(tang[i - 1], tang[i]);
        const s = axis.length();
        if (s > 1e-6) normal.applyAxisAngle(axis.normalize(), Math.asin(Math.min(1, s)));
        along += path[i].p.distanceTo(path[i - 1].p);
      }
      const bin = new THREE.Vector3().crossVectors(tang[i], normal).normalize();
      const ring = [];
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const dir = normal.clone().multiplyScalar(Math.cos(a)).addScaledVector(bin, Math.sin(a));
        const p = path[i].p.clone().addScaledVector(dir, path[i].r);
        ring.push(this.vert(p, dir, s / segs * uvScale, along / circ * uvScale, 0, ao(i / (n - 1)), dir, wind(p)));
      }
      rings.push(ring);
    }
    for (let i = 0; i < n - 1; i++) {
      for (let s = 0; s < segs; s++) {
        const a = rings[i][s], b = rings[i][s + 1], c = rings[i + 1][s], d = rings[i + 1][s + 1];
        this.idx.push(a, c, b, b, c, d);
      }
    }
    if (cap) {
      const last = path[n - 1];
      const c = this.vert(last.p, tang[n - 1], 0.5, along / circ * uvScale, 0, ao(1), tang[n - 1], wind(last.p));
      for (let s = 0; s < segs; s++) this.idx.push(rings[n - 1][s], c, rings[n - 1][s + 1]);
    }
  }

  // A foliage card: centre, unit right / up axes (its plane), half sizes,
  // atlas rect [u0, v0, u1, v1], crown normal, AO, wind.
  card(c, right, up, hw, hh, rect, canopy, ao, wind, bend = 0) {
    const n = new THREE.Vector3().crossVectors(right, up).normalize();
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const ids = corners.map(([x, y]) => {
      // cards curl slightly (bend): the edges dip behind the centre
      const p = c.clone().addScaledVector(right, x * hw).addScaledVector(up, y * hh).addScaledVector(n, -bend * (x * x) * hw);
      return this.vert(p, n, rect[0] + (x * 0.5 + 0.5) * (rect[2] - rect[0]), rect[1] + (y * 0.5 + 0.5) * (rect[3] - rect[1]), 1, ao, canopy, wind);
    });
    this.idx.push(ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(this.leaf, 1));
    g.setAttribute('aAO', new THREE.Float32BufferAttribute(this.ao, 1));
    g.setAttribute('aCanopy', new THREE.Float32BufferAttribute(this.can, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.wind, 1));
    const count = this.pos.length / 3;
    g.setIndex(count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

// leaf atlas cells [u0, v0, u1, v1]
const CELL = {
  broadleaf: [0, 0.5, 0.5, 1],
  tropical: [0.5, 0.5, 1, 1],
  conifer: [0, 0, 0.5, 0.5],
  palm: [0.5, 0, 1, 0.5],
};

// a branch: curved polyline from `start` along `dir`, bending toward `bendTo`
function branchPath(start, dir, length, r0, r1, bendTo, bend, steps) {
  const path = [];
  const d = dir.clone().normalize();
  const p = start.clone();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    path.push({ p: p.clone(), r: r0 + (r1 - r0) * t });
    d.lerp(bendTo, bend / steps).normalize();
    p.addScaledVector(d, length / steps);
  }
  return path;
}

const UP = new THREE.Vector3(0, 1, 0);

function randomUnit(rand) {
  const z = rand() * 2 - 1, a = rand() * Math.PI * 2, s = Math.sqrt(1 - z * z);
  return new THREE.Vector3(s * Math.cos(a), z, s * Math.sin(a));
}

// basis for a foliage card facing roughly along `n`, spun randomly
function cardAxes(n, rand) {
  const t = Math.abs(n.y) < 0.95 ? UP : new THREE.Vector3(1, 0, 0);
  const right = new THREE.Vector3().crossVectors(t, n).normalize();
  const up = new THREE.Vector3().crossVectors(n, right).normalize();
  const a = (rand() - 0.5) * Math.PI;
  const r2 = right.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
  const u2 = up.clone().multiplyScalar(Math.cos(a)).addScaledVector(right, -Math.sin(a));
  return [r2, u2];
}

// Deciduous / tropical hardwood: a trunk that forks into a few scaffold
// limbs, secondary branches, and a crown of leaf sprays clustered on the
// branch ends (gaps between the clusters show sky and inner shadow).
function buildHardwood(seed, opt) {
  const rand = rng(seed);
  const b = new TreeBuilder();
  const { trunkH, crownY, crownR, crownH, limbs, limbLen, limbUp, cards, cardSize, cell, flat } = opt;
  const center = new THREE.Vector3(0, crownY, 0);
  const crownAO = (p) => {
    const q = p.clone().sub(center);
    const e = Math.sqrt((q.x * q.x + q.z * q.z) / (crownR * crownR) + (q.y * q.y) / (crownH * crownH));
    return 0.3 + 0.7 * smooth(0.25, 1.0, e) * (0.75 + 0.25 * smooth(-crownH, crownH, q.y));
  };
  const windAt = (p) => Math.min(1, Math.pow(Math.max(p.y, 0) / (crownY + crownH), 2) * 0.6 + Math.max(0, Math.hypot(p.x, p.z) - 0.02) * 1.4);

  // trunk, slightly leaning and with a root flare
  const lean = new THREE.Vector3((rand() - 0.5) * 0.06, 1, (rand() - 0.5) * 0.06).normalize();
  const trunk = [];
  const r0 = 0.024 * opt.girth;
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    const p = lean.clone().multiplyScalar(trunkH * t);
    p.x += Math.sin(t * 5 + seed) * 0.008;
    trunk.push({ p, r: r0 * (1 - 0.35 * t) * (i === 0 ? 1.5 : i === 1 ? 1.12 : 1) });
  }
  b.tube(trunk, 9, { ao: (t) => 0.55 + 0.25 * t, wind: windAt, uvScale: 2 });
  const top = trunk[trunk.length - 1].p;

  // scaffold limbs and their branches; foliage sprays at the twig ends
  const tips = [];
  for (let i = 0; i < limbs; i++) {
    const az = (i / limbs) * Math.PI * 2 + rand() * 0.8;
    const el = limbUp + (rand() - 0.5) * 0.35;
    const dir = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    const start = top.clone().addScaledVector(lean, -trunkH * (0.12 + rand() * 0.2));
    const len = limbLen * (0.75 + rand() * 0.45);
    const target = flat ? new THREE.Vector3(dir.x, 0.15, dir.z).normalize() : UP;
    const path = branchPath(start, dir, len, r0 * 0.62, r0 * 0.16, target, flat ? 0.6 : 0.35, 4);
    b.tube(path, 6, { ao: (t) => 0.5 + 0.4 * t, wind: windAt });
    const end = path[path.length - 1].p;
    tips.push(end);
    // secondary branches off the limb
    const subs = 2 + Math.floor(rand() * 3);
    for (let s = 0; s < subs; s++) {
      const at = path[1 + Math.floor(rand() * (path.length - 2))];
      const sd = dir.clone().add(randomUnit(rand).multiplyScalar(0.9)).add(UP.clone().multiplyScalar(0.35)).normalize();
      const sp = branchPath(at.p, sd, len * (0.35 + rand() * 0.3), at.r * 0.55, 0.0012, UP, 0.2, 3);
      b.tube(sp, 4, { ao: () => 0.6, wind: windAt });
      tips.push(sp[sp.length - 1].p);
    }
  }

  // foliage: sprays around the twig ends (clumped crown), the rest filling
  // the crown's outer shell
  const rect = CELL[cell];
  for (let i = 0; i < cards; i++) {
    let p;
    if (i < cards * 0.55) {
      const tip = tips[i % tips.length];
      p = tip.clone().add(randomUnit(rand).multiplyScalar(crownR * (0.1 + rand() * 0.28)));
    } else {
      const d = randomUnit(rand);
      if (d.y < -0.55) d.y = -d.y * 0.4;
      const t = 0.55 + 0.45 * Math.sqrt(rand());
      p = center.clone().add(new THREE.Vector3(d.x * crownR, d.y * crownH, d.z * crownR).multiplyScalar(t));
    }
    // keep the crown's silhouette (no sprays far outside it)
    const q = p.clone().sub(center);
    const e = Math.sqrt((q.x * q.x + q.z * q.z) / (crownR * crownR) + (q.y * q.y) / (crownH * crownH));
    if (e > 1.12) p = center.clone().add(q.multiplyScalar(1.12 / e));
    const canopy = new THREE.Vector3(q.x / crownR, q.y / crownH, q.z / crownR).normalize();
    // cards face outward-ish (and up: leaves turn to the light)
    const face = canopy.clone().multiplyScalar(0.7).add(randomUnit(rand).multiplyScalar(0.55)).add(UP.clone().multiplyScalar(0.3)).normalize();
    const [right, up] = cardAxes(face, rand);
    const s = cardSize * (0.75 + rand() * 0.5);
    b.card(p, right, up, s, s, rect, canopy, crownAO(p), 1, 0.25);
  }
  return b;
}

// Conifer: one straight trunk to the top, whorls of drooping branches that
// shorten toward the tip, needle sprays along each branch (a narrow cone).
function buildConifer(seed) {
  const rand = rng(seed);
  const b = new TreeBuilder();
  const windAt = (p) => Math.min(1, Math.pow(Math.max(p.y, 0), 2) * 0.5 + Math.hypot(p.x, p.z) * 2.0);
  const trunk = [];
  const r0 = 0.02;
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    trunk.push({ p: new THREE.Vector3(Math.sin(t * 4 + seed) * 0.004, t * 0.99, 0), r: r0 * (1 - 0.92 * t) * (i === 0 ? 1.4 : 1) });
  }
  b.tube(trunk, 8, { ao: (t) => 0.45 + 0.4 * t, wind: windAt, uvScale: 2 });
  const rect = CELL.conifer;
  const base = 0.16;
  for (let y = base; y < 0.97; y += 0.034 + rand() * 0.012) {
    const k = (y - base) / (1 - base);                // 0 at the lowest whorl
    const len = 0.03 + 0.25 * Math.pow(1 - k, 0.95);
    const count = 5 + Math.floor(rand() * 3);
    const phase = rand() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      const az = phase + (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.4;
      const out = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
      const dir = out.clone().addScaledVector(UP, 0.25 - 0.45 * (1 - k) + (rand() - 0.5) * 0.15).normalize();
      const start = new THREE.Vector3(0, y, 0);
      const droop = new THREE.Vector3(out.x, -0.6, out.z).normalize();
      const path = branchPath(start, dir, len, 0.0045 * (1 - k * 0.6), 0.0008, droop, 0.25, 3);
      if (len > 0.08) b.tube(path, 3, { ao: () => 0.45 + 0.3 * k, wind: windAt });
      // needle sprays along the branch out to its tip: pairs of crossed
      // cards (one lying nearly flat, one rolled ~60 degrees about the
      // branch), overlapping like layered boughs
      const n = Math.max(2, Math.round(len / 0.04));
      for (let j = 0; j < n; j++) {
        const t = 0.18 + 0.86 * (j + 0.5) / n;
        const tt = Math.min(t, 1) * (path.length - 1);
        const pi = Math.min(path.length - 2, Math.floor(tt));
        const p = path[pi].p.clone().lerp(path[pi + 1].p, tt - pi);
        if (t > 1) p.addScaledVector(dir, (t - 1) * len);
        const along = path[pi + 1].p.clone().sub(path[pi].p).normalize();
        const side = new THREE.Vector3().crossVectors(UP, along).normalize();
        const flat = side.clone().multiplyScalar(0.94).addScaledVector(UP, 0.34).add(randomUnit(rand).multiplyScalar(0.12)).normalize();
        const taper = 0.55 + 0.45 * (1 - k);
        const hw = 0.048 * (0.85 + rand() * 0.3);
        const hh = 0.036 * taper * (0.8 + rand() * 0.4) * (1.1 - 0.4 * t);
        const radial = Math.hypot(p.x, p.z);
        const cone = 0.04 + 0.27 * (1 - k);
        const canopy = new THREE.Vector3(p.x, 0, p.z).normalize().multiplyScalar(0.9).addScaledVector(UP, 0.45).normalize();
        const ao = 0.28 + 0.72 * smooth(0.0, 1.0, radial / cone) * (0.7 + 0.3 * k);
        b.card(p, along, flat, hw, hh, rect, canopy, ao, 1, 0.12);
        const roll = flat.clone().applyAxisAngle(along, (rand() < 0.5 ? -1 : 1) * (0.9 + rand() * 0.3));
        b.card(p, along, roll, hw * 0.9, hh * 0.8, rect, canopy, ao * 0.9, 1, 0.1);
      }
    }
  }
  // leader at the very top
  const tip = new THREE.Vector3(0, 0.97, 0);
  for (let i = 0; i < 3; i++) {
    const [r, u] = cardAxes(new THREE.Vector3(Math.cos(i * 2.1), 0, Math.sin(i * 2.1)), rand);
    b.card(tip, u.y > 0 ? r : r.negate(), UP, 0.025, 0.05, rect, UP, 1, 1);
  }
  return b;
}

// Palm: a slender, curving ringed trunk and a crown of arching fronds; each
// frond is a strip folded into a shallow V along its rachis.
function buildPalm(seed) {
  const rand = rng(seed);
  const b = new TreeBuilder();
  const windAt = (p) => Math.min(1, Math.pow(Math.max(p.y, 0), 2) * 0.7 + Math.hypot(p.x, p.z) * 1.2);
  const bendDir = new THREE.Vector3(Math.cos(seed), 0, Math.sin(seed));
  const trunk = [];
  const H = 0.86;
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const p = new THREE.Vector3(0, H * t, 0).addScaledVector(bendDir, 0.1 * t * t);
    trunk.push({ p, r: 0.017 * (1.25 - 0.4 * t) * (i === 0 ? 1.35 : 1) });
  }
  b.tube(trunk, 8, { ao: (t) => 0.6 + 0.3 * t, wind: windAt, uvScale: 3 });
  const top = trunk[10].p;
  const rect = CELL.palm;
  const fronds = 13;
  for (let f = 0; f < fronds; f++) {
    const az = (f / fronds) * Math.PI * 2 + rand() * 0.3;
    const young = f % 4 === 0;
    const out = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
    const el = young ? 0.9 + rand() * 0.3 : 0.15 + rand() * 0.55;
    const len = (young ? 0.22 : 0.34) * (0.85 + rand() * 0.3);
    const dir = out.clone().multiplyScalar(Math.cos(el)).addScaledVector(UP, Math.sin(el));
    const path = branchPath(top, dir, len, 0, 0, new THREE.Vector3(out.x, -1.2, out.z).normalize(), young ? 0.3 : 0.9, 7);
    const side = new THREE.Vector3().crossVectors(UP, out).normalize();
    // V-folded strip: two halves hinge on the rachis
    const rows = [];
    for (let i = 0; i < path.length; i++) {
      const t = i / (path.length - 1);
      const w = 0.075 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.004;
      const p = path[i].p;
      const droop = UP.clone().multiplyScalar(-0.35 * w);
      const l = p.clone().addScaledVector(side, -w).add(droop);
      const r = p.clone().addScaledVector(side, w).add(droop);
      const canopy = p.clone().sub(top).normalize().addScaledVector(UP, 0.5).normalize();
      const ao = 0.55 + 0.45 * t;
      const n = UP.clone();
      rows.push([
        b.vert(l, n, rect[0], rect[1] + t * (rect[3] - rect[1]), 1, ao, canopy, 1),
        b.vert(p, n, (rect[0] + rect[2]) * 0.5, rect[1] + t * (rect[3] - rect[1]), 1, ao, canopy, 1),
        b.vert(r, n, rect[2], rect[1] + t * (rect[3] - rect[1]), 1, ao, canopy, 1),
      ]);
    }
    for (let i = 0; i < rows.length - 1; i++) {
      for (let k = 0; k < 2; k++) {
        const a = rows[i][k], c = rows[i][k + 1], d = rows[i + 1][k], e = rows[i + 1][k + 1];
        b.idx.push(a, d, c, c, d, e);
      }
    }
  }
  // fix the frond normals from their triangles (smooth per frond)
  return b;
}

function computeCardNormals(b) {
  // palm strips: per-vertex normals from the faces (cards already carry theirs)
  const pos = b.pos, nrm = b.nrm;
  const acc = new Float32Array(nrm.length);
  for (let i = 0; i < b.idx.length; i += 3) {
    const [a, c, d] = [b.idx[i], b.idx[i + 1], b.idx[i + 2]];
    if (!b.leaf[a]) continue;
    const ax = pos[c * 3] - pos[a * 3], ay = pos[c * 3 + 1] - pos[a * 3 + 1], az = pos[c * 3 + 2] - pos[a * 3 + 2];
    const bx = pos[d * 3] - pos[a * 3], by = pos[d * 3 + 1] - pos[a * 3 + 1], bz = pos[d * 3 + 2] - pos[a * 3 + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    for (const v of [a, c, d]) { acc[v * 3] += nx; acc[v * 3 + 1] += ny; acc[v * 3 + 2] += nz; }
  }
  for (let v = 0; v < b.leaf.length; v++) {
    const l = Math.hypot(acc[v * 3], acc[v * 3 + 1], acc[v * 3 + 2]);
    if (l > 0) { nrm[v * 3] = acc[v * 3] / l; nrm[v * 3 + 1] = acc[v * 3 + 1] / l; nrm[v * 3 + 2] = acc[v * 3 + 2] / l; }
  }
}

/**
 * Build every species. Returns [{ name, geometry, bounds: { centerY, radius } }]
 * in SPECIES order; bounds is the impostor sphere (in tree heights).
 */
export function buildTreeModels() {
  const builders = [
    buildHardwood(11, { trunkH: 0.42, crownY: 0.64, crownR: 0.34, crownH: 0.3, limbs: 6, limbLen: 0.3, limbUp: 0.75, cards: 260, cardSize: 0.085, cell: 'broadleaf', flat: false, girth: 1 }),
    buildHardwood(23, { trunkH: 0.62, crownY: 0.82, crownR: 0.42, crownH: 0.17, limbs: 7, limbLen: 0.36, limbUp: 0.45, cards: 250, cardSize: 0.095, cell: 'tropical', flat: true, girth: 0.9 }),
    buildConifer(37),
    buildPalm(5),
  ];
  computeCardNormals(builders[3]);
  return builders.map((b, i) => {
    const geometry = b.geometry();
    const box = geometry.boundingBox;
    const centerY = (box.min.y + box.max.y) * 0.5;
    const halfH = (box.max.y - box.min.y) * 0.5;
    const halfW = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z);
    // the impostor frame must hold the tree from any direction
    const radius = Math.hypot(halfH, halfW) * 1.02;
    return { name: SPECIES[i], geometry, bounds: { centerY, radius } };
  });
}

// ---------------------------------------------------------------- textures
// RGBA8 rasters drawn in JS (no canvas: works in workers and tests too).

function makeRaster(size) {
  return { size, data: new Uint8Array(size * size * 4) };
}

// filled, rotated ellipse-ish leaf blade with a midrib and darker margin
function drawLeaf(r, cx, cy, len, wid, ang, tone, opts = {}) {
  const { data, size } = r;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const ext = Math.ceil(Math.max(len, wid)) + 2;
  const x0 = Math.max(0, Math.floor(cx - ext)), x1 = Math.min(size - 1, Math.ceil(cx + ext));
  const y0 = Math.max(0, Math.floor(cy - ext)), y1 = Math.min(size - 1, Math.ceil(cy + ext));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const u = (dx * ca + dy * sa) / len;        // along the blade, -1..1
      const v = (-dx * sa + dy * ca) / wid;       // across
      // blade outline: pointed at the tip, rounded at the base
      const t = (u + 1) * 0.5;
      const prof = opts.needle ? 1 : Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t))), 0.75) * (t < 0.15 ? t / 0.15 : 1);
      const e = Math.abs(v) / Math.max(prof, 1e-3);
      if (u < -1 || u > 1 || e > 1) continue;
      const rib = Math.exp(-Math.pow(v / 0.08, 2)) * (opts.needle ? 0 : 0.18);
      const margin = smooth(0.7, 1.0, e) * 0.25;
      const vein = opts.needle ? 0 : Math.max(0, Math.sin((u * 6 + Math.abs(v) * 3) * Math.PI)) * 0.05;
      const lum = Math.min(1, tone[3] * (1 + rib + vein - margin) * (0.88 + 0.12 * (1 - t)));
      const i = (y * size + x) * 4;
      data[i] = Math.min(255, tone[0] * lum * 255);
      data[i + 1] = Math.min(255, tone[1] * lum * 255);
      data[i + 2] = Math.min(255, tone[2] * lum * 255);
      data[i + 3] = 255;
    }
  }
}

function drawLine(r, ax, ay, bx, by, w, col) {
  const { data, size } = r;
  const minx = Math.max(0, Math.floor(Math.min(ax, bx) - w)), maxx = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + w));
  const miny = Math.max(0, Math.floor(Math.min(ay, by) - w)), maxy = Math.min(size - 1, Math.ceil(Math.max(ay, by) + w));
  const dx = bx - ax, dy = by - ay, l2 = Math.max(dx * dx + dy * dy, 1e-6);
  for (let y = miny; y <= maxy; y++) {
    for (let x = minx; x <= maxx; x++) {
      const px = x + 0.5 - ax, py = y + 0.5 - ay;
      const t = Math.min(1, Math.max(0, (px * dx + py * dy) / l2));
      const ex = px - dx * t, ey = py - dy * t;
      if (ex * ex + ey * ey > w * w) continue;
      const i = (y * size + x) * 4;
      data[i] = col[0] * 255; data[i + 1] = col[1] * 255; data[i + 2] = col[2] * 255; data[i + 3] = 255;
    }
  }
}

// neutral green-grey leaf tones (the species colour multiplies them):
// [r, g, b, luminance]
function leafTone(rand) {
  const hue = rand();
  const lum = 0.62 + rand() * 0.38;
  return [0.86 + hue * 0.14, 1.0, 0.8 + (1 - hue) * 0.12, lum];
}

/** The 2 x 2 leaf atlas (see CELL) as a mipmapped RGBA texture. */
export function buildLeafTexture(size = 1024) {
  const steps = leafAtlasSteps(size);
  for (;;) { const s = steps.next(); if (s.done) return s.value; }
}

/**
 * The same atlas, drawn in slices with `pause()` awaited between them (the
 * trees addon prepares it without freezing a frame for its ~0.3 s).
 */
export async function buildLeafTextureAsync(size = 1024, pause = () => new Promise((r) => setTimeout(r, 0))) {
  const steps = leafAtlasSteps(size);
  for (;;) { const s = steps.next(); if (s.done) return s.value; await pause(); }
}

// the atlas drawing, yielding between slices of roughly equal cost
function* leafAtlasSteps(size) {
  const r = makeRaster(size);
  const half = size / 2;
  const rand = rng(97);
  const stem = [0.5, 0.42, 0.3];
  // broadleaf spray (top-left): twigs with ovate leaves
  {
    const ox = 0, oy = half;
    for (let s = 0; s < 7; s++) {
      if (s % 3 === 2) yield;
      const cx = ox + half * (0.2 + rand() * 0.6), cy = oy + half * (0.2 + rand() * 0.6);
      const ang = rand() * Math.PI * 2;
      const L = half * 0.32;
      const ex = cx + Math.cos(ang) * L, ey = cy + Math.sin(ang) * L;
      drawLine(r, cx, cy, ex, ey, 1.6, stem);
      for (let k = 0; k < 9; k++) {
        const t = k / 8;
        const px = cx + (ex - cx) * t, py = cy + (ey - cy) * t;
        const side = k % 2 ? 1 : -1;
        const la = ang + side * (0.7 + rand() * 0.4);
        const len = half * (0.055 + rand() * 0.03);
        drawLeaf(r, px + Math.cos(la) * len * 0.9, py + Math.sin(la) * len * 0.9, len, len * 0.5, la, leafTone(rand));
      }
    }
    for (let k = 0; k < 70; k++) {
      const len = half * (0.045 + rand() * 0.035);
      drawLeaf(r, ox + half * (0.1 + rand() * 0.8), oy + half * (0.1 + rand() * 0.8), len, len * 0.5, rand() * 6.28, leafTone(rand));
    }
  }
  yield;
  // tropical (top-right): large glossy elongated leaves
  {
    const ox = half, oy = half;
    for (let k = 0; k < 34; k++) {
      const len = half * (0.09 + rand() * 0.06);
      const ang = rand() * 6.28;
      const cx = ox + half * (0.15 + rand() * 0.7), cy = oy + half * (0.15 + rand() * 0.7);
      drawLine(r, cx - Math.cos(ang) * len * 1.2, cy - Math.sin(ang) * len * 1.2, cx, cy, 1.4, stem);
      drawLeaf(r, cx + Math.cos(ang) * len * 0.2, cy + Math.sin(ang) * len * 0.2, len, len * 0.36, ang, leafTone(rand));
    }
  }
  yield;
  // conifer (bottom-left): ONE bough spray filling the cell (a card is one
  // spray): a twig along u, side twigs angled forward, all furred with
  // needles pointing toward the tip; the spray tapers to its tip
  {
    const ox = 0, oy = 0;
    const cy = oy + half * 0.5;
    const x0 = ox + half * 0.03, x1 = ox + half * 0.97;
    const twigs = [[x0, cy, x1, cy]];
    for (let k = 0; k < 9; k++) {
      const t = 0.08 + k * 0.1;
      const bx = x0 + (x1 - x0) * t;
      const reach = half * 0.42 * (1 - t * 0.75);
      for (const side of [-1, 1]) {
        const a = side * (0.62 + rand() * 0.2);
        twigs.push([bx, cy, bx + Math.cos(a) * reach, cy + Math.sin(a) * reach]);
      }
    }
    for (let w = 0; w < twigs.length; w++) {
      if (w % 4 === 3) yield;
      const [ax, ay, bx, by] = twigs[w];
      drawLine(r, ax, ay, bx, by, 1.8, stem);
      const len = Math.hypot(bx - ax, by - ay);
      const dir = Math.atan2(by - ay, bx - ax);
      const n = Math.round(len / 2.2);
      for (let k = 0; k < n; k++) {
        const t = (k + rand()) / n;
        const px = ax + (bx - ax) * t, py = ay + (by - ay) * t;
        for (const side of [-1, 1]) {
          const a = dir + side * (0.75 + rand() * 0.3);
          const nl = half * (0.05 + rand() * 0.018) * (1 - 0.45 * t);
          const tone = leafTone(rand); tone[3] *= 0.9;
          drawLeaf(r, px + Math.cos(a) * nl, py + Math.sin(a) * nl, nl, 1.6, a, tone, { needle: true });
        }
      }
    }
  }
  yield;
  // palm frond (bottom-right): rachis up the middle, leaflets either side
  {
    const ox = half, oy = 0;
    const cx = ox + half * 0.5;
    drawLine(r, cx, oy, cx, oy + half, 2.2, stem);
    for (let k = 0; k < 46; k++) {
      if (k % 4 === 3) yield;
      const t = (k + 0.5) / 46;
      const py = oy + half * t;
      for (const side of [-1, 1]) {
        const len = half * 0.23 * Math.sin(Math.PI * Math.min(1, t * 1.1)) + 4;
        const ang = side > 0 ? -0.35 : Math.PI + 0.35;
        drawLeaf(r, cx + Math.cos(ang) * len, py + Math.sin(ang) * len, len, 3.2, ang, leafTone(rand));
      }
    }
  }
  yield;
  // transparent texels carry a dull foliage colour (no dark fringes once
  // mipmaps blend them in)
  const { data } = r;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) { data[i] = 150; data[i + 1] = 170; data[i + 2] = 130; }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;   // sRGB-encoded, decoded in the shader
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/** Tileable bark: vertical fissures and plates, neutral (the bark colour multiplies it). */
export function buildBarkTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const rand = rng(41);
  // a few tileable sine stacks: fissures run along v (the trunk)
  const waves = Array.from({ length: 6 }, (_, i) => ({ f: 2 + i * 3 + Math.floor(rand() * 3), p: rand() * 6.28, a: 0.6 / (i + 1), g: 1 + Math.floor(rand() * 3) }));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      let s = 0;
      for (const w of waves) s += Math.sin((u * w.f + Math.sin(v * Math.PI * 2 * w.g + w.p) * 0.08) * Math.PI * 2 + w.p) * w.a;
      const fiss = Math.pow(Math.max(0, 1 - Math.abs(s) * 1.6), 3);
      const plate = 0.5 + 0.5 * Math.sin((v * 7 + Math.sin(u * 6.28 * 3) * 0.3) * Math.PI * 2);
      const lum = 0.75 - fiss * 0.5 + plate * 0.08 + (rand() - 0.5) * 0.08;
      const i = (y * size + x) * 4;
      data[i] = Math.max(0, Math.min(255, lum * 255));
      data[i + 1] = Math.max(0, Math.min(255, lum * 245));
      data[i + 2] = Math.max(0, Math.min(255, lum * 230));
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;   // sRGB-encoded, decoded in the shader
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
