// ============================================================================
// The river network of a routed drainage (see Erosion.js), as curves on the
// sphere: every cell that gathers enough water becomes a node, joined to the
// cell it drains into, and each node gives one reach: a quadratic Bezier
// through it, from the middle of the way to its main tributary to the middle
// of the way downstream. Reaches meet end to end with the same tangent, so a
// river is one smooth line. The planet draws rivers from these curves (exact
// distance to the line, see simTerrainProgram.js): a river stays a clean
// ribbon of water at any zoom, however coarse the maps are.
//
// A network is a Float32Array, 8 values per reach:
//   longitude, latitude (radians)   of its upstream end
//   longitude, latitude             of its control point
//   longitude, latitude             of its downstream end
//   strength upstream, downstream   0 at a source, growing with the
//                                   discharge up to 1
// ============================================================================

const TAU = Math.PI * 2;

export const RIVER_STRIDE = 8;
/** Largest width scale (the riverWidth parameter) the river map is laid out for. */
export const RIVER_MAX_WIDTH = 2;
/** Reaches a texel of the river map can list. */
export const RIVER_LIST = 8;
/**
 * Meanders: the planet looks a river up a little aside of where it stands,
 * by a slow noise: amplitude (in cells of a 1024-wide map) and frequency
 * (per unit of direction; bends ~2 such cells long).
 */
export const RIVER_MEANDER = 0.22;
export const RIVER_MEANDER_FREQ = 1024 / (TAU * 2);
/** Smallest catchment of a river, in cells: streams one cell apart would run into each other. */
const RIVER_MIN_CELLS = 16;

const smooth01 = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Half-width of a river of strength `s`, in cells of a map `width` texels
 * around (the same on the ground whatever the map's resolution).
 */
export function riverHalfWidth(s, widthScale, width) {
  return Math.min(widthScale, RIVER_MAX_WIDTH) * (width / 1024) * (0.19 * s + 0.035 * smooth01(0, 0.06, s));
}
/** How far beyond the water's edge the banks rise (cells). */
export function riverBank(halfWidth, width) {
  return 0.08 * (width / 1024) + 0.5 * halfWidth;
}
/** How far beyond the water's edge the valley floor reaches: the small relief dies down toward the river (cells). */
export function riverValley(halfWidth, width) {
  return 0.25 * (width / 1024) + 1.5 * halfWidth;
}

/**
 * Discharge (km2 of rain-weighted catchment) -> 0..1: streams from ~30 000
 * km2 (and no less than `floor`, what the grid resolves), 1 for the greatest rivers.
 */
function strengthOf(km2, floor) {
  const lo = Math.max(4.5, Math.log10(floor));
  return Math.min(1, Math.max(0, (Math.log10(Math.max(km2, 1)) - lo) / (6.5 - lo)));
}

/**
 * Trace the rivers of `eroder` (after route()) over `elev` (km, sea at 0).
 * Returns the network (see above), main rivers first.
 */
export function traceRivers(grid, eroder, elev) {
  const { dirs, count: M } = grid;
  const { receiver, flow, order, landCount } = eroder;
  const cell2 = eroder.cellKm * eroder.cellKm;
  const strength = new Float32Array(M);
  const mainDonor = new Int32Array(M).fill(-1);
  const nodes = [];
  // (order: receivers before their donors)
  for (let o = 0; o < landCount; o++) {
    const c = order[o];
    if (receiver[c] < 0) continue;
    const s = strengthOf(flow[c] * cell2, RIVER_MIN_CELLS * cell2);
    if (s <= 0) continue;
    strength[c] = s;
    nodes.push(c);
  }
  for (const c of nodes) {
    const r = receiver[c];
    if (strength[r] > 0 && (mainDonor[r] < 0 || flow[c] > flow[mainDonor[r]])) mainDonor[r] = c;
  }

  // positions: cell centres, then smoothed along each river (the steps of
  // the grid's eight directions round into bends); ends stay where they are
  let pos = new Float32Array(M * 3);
  for (const c of nodes) {
    pos[c * 3] = dirs[c * 3]; pos[c * 3 + 1] = dirs[c * 3 + 1]; pos[c * 3 + 2] = dirs[c * 3 + 2];
    const r = receiver[c];
    if (strength[r] <= 0) { pos[r * 3] = dirs[r * 3]; pos[r * 3 + 1] = dirs[r * 3 + 1]; pos[r * 3 + 2] = dirs[r * 3 + 2]; }
  }
  let next = new Float32Array(M * 3);
  for (let pass = 0; pass < 3; pass++) {
    next.set(pos);
    for (const c of nodes) {
      const r = receiver[c], d = mainDonor[c];
      if (d < 0) continue;
      for (let k = 0; k < 3; k++) next[c * 3 + k] = 0.5 * pos[c * 3 + k] + 0.25 * (pos[r * 3 + k] + pos[d * 3 + k]);
      const l = Math.hypot(next[c * 3], next[c * 3 + 1], next[c * 3 + 2]) || 1;
      next[c * 3] /= l; next[c * 3 + 1] /= l; next[c * 3 + 2] /= l;
    }
    [pos, next] = [next, pos];
  }

  nodes.sort((a, b) => flow[b] - flow[a]);
  const out = new Float32Array(nodes.length * RIVER_STRIDE);
  // a point between two nodes (w: weight of the second), as longitude / latitude
  const put = (o, a, b, w) => {
    let x = pos[a * 3] * (1 - w) + pos[b * 3] * w;
    let y = pos[a * 3 + 1] * (1 - w) + pos[b * 3 + 1] * w;
    let z = pos[a * 3 + 2] * (1 - w) + pos[b * 3 + 2] * w;
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    out[o] = Math.atan2(z, x);
    out[o + 1] = Math.asin(Math.max(-1, Math.min(1, y)));
  };
  let n = 0;
  for (const c of nodes) {
    const r = receiver[c], d = mainDonor[c];
    // downstream: halfway to the next node of the same river; a tributary
    // runs on into the river it joins, a mouth into the sea
    const through = strength[r] > 0 && mainDonor[r] === c;
    if (d >= 0) {
      put(n, d, c, 0.5);
      put(n + 2, c, c, 0);
      out[n + 6] = 0.5 * (strength[d] + strength[c]);
    } else {
      // a source: a straight start, from nothing
      put(n, c, c, 0);
      put(n + 2, c, r, through ? 0.25 : 0.5);
      out[n + 6] = 0;
    }
    put(n + 4, c, r, through ? 0.5 : 1);
    out[n + 7] = through ? 0.5 * (strength[c] + strength[r]) : strength[c];
    n += RIVER_STRIDE;
  }
  return out;
}

/**
 * The network as straight pieces, `steps` per reach, in degrees:
 * Float32Array, 6 values per piece (longitude, latitude, strength 0..1 of
 * its upstream end, then of its downstream end).
 */
export function riverSegments(rivers, steps = 4) {
  const reaches = Math.floor((rivers?.length ?? 0) / RIVER_STRIDE);
  steps = Math.max(1, Math.floor(steps));
  const out = new Float32Array(reaches * steps * 6);
  const deg = 180 / Math.PI;
  for (let k = 0, o = 0; k < reaches; k++) {
    const i = k * RIVER_STRIDE;
    const ax = rivers[i], ay = rivers[i + 1];
    const cx = ax + wrapPi(rivers[i + 2] - ax), cy = rivers[i + 3];
    const bx = ax + wrapPi(rivers[i + 4] - ax), by = rivers[i + 5];
    const sa = rivers[i + 6], sb = rivers[i + 7];
    let px = ax, py = ay, ps = sa;
    for (let s = 1; s <= steps; s++, o += 6) {
      const t = s / steps, u = 1 - t;
      const x = u * u * ax + 2 * u * t * cx + t * t * bx, y = u * u * ay + 2 * u * t * cy + t * t * by;
      const st = sa + (sb - sa) * t;
      out[o] = wrapPi(px) * deg; out[o + 1] = py * deg; out[o + 2] = ps;
      out[o + 3] = wrapPi(x) * deg; out[o + 4] = y * deg; out[o + 5] = st;
      px = x; py = y; ps = st;
    }
  }
  return out;
}

const wrapPi = (a) => a - TAU * Math.round(a / TAU);

/**
 * Distance of the origin to the quadratic Bezier a -> c -> b (CPU mirror of
 * the GLSL simReachDist). out: [distance, position along the reach 0..1,
 * foot x, foot y].
 */
export function reachDistance(ax, ay, cx, cy, bx, by, out) {
  const ux = 2 * (cx - ax), uy = 2 * (cy - ay);
  const vx = ax - 2 * cx + bx, vy = ay - 2 * cy + by;
  // the best of five samples, refined
  let best = Infinity, t = 0;
  for (let i = 0; i < 5; i++) {
    const s = i * 0.25;
    const qx = ax + (ux + vx * s) * s, qy = ay + (uy + vy * s) * s;
    const d = qx * qx + qy * qy;
    if (d < best) { best = d; t = s; }
  }
  for (let i = 0; i < 3; i++) {
    const qx = ax + (ux + vx * t) * t, qy = ay + (uy + vy * t) * t;
    const dx = ux + 2 * vx * t, dy = uy + 2 * vy * t;
    t = Math.min(1, Math.max(0, t - (qx * dx + qy * dy) / Math.max(dx * dx + dy * dy, 1e-9)));
  }
  const fx = ax + (ux + vx * t) * t, fy = ay + (uy + vy * t) * t;
  out[0] = Math.hypot(fx, fy); out[1] = t; out[2] = fx; out[3] = fy;
  return out[0];
}

// ---------------------------------------------------------------------------
// The river map: what the planet looks rivers up in.
//   heads   two values per texel of the latitude / longitude maps (kept in
//           the height map's spare channels): where the texel's list of
//           reaches starts (in texels of `data`) and how many it holds:
//           every reach whose water or banks can touch the texel. A count
//           of -1: no reach, but one close enough that a meander could
//           bring a point of the texel to it (the planet must look)
//   data    the lists, a float texture as wide as the maps: two texels per
//           reach, (lonA, latA, lonC, latC) then (lonB, latB, strength A,
//           strength B)
// Distances are measured in cells (one cell = one texel of latitude), on the
// plane tangent at the point looked up.
// ---------------------------------------------------------------------------

/**
 * Lay the network out as a river map for `width` x `height` maps. The heads
 * are written into `heads` (4 values per texel, at offsets 2 and 3).
 * Returns the lists { data: Float32Array (rgba), width, height }, or null
 * without rivers.
 */
export function rasterizeRivers(rivers, width, height, heads) {
  const reaches = Math.floor((rivers?.length ?? 0) / RIVER_STRIDE);
  if (!reaches) return null;
  const cell = TAU / width;
  const n = width * height;
  let cap = reaches * 16;
  let cTexel = new Int32Array(cap), cReach = new Int32Array(cap), cDist = new Float32Array(cap);
  let found = 0;
  const count = new Int32Array(n + 1);
  const d = [0, 0, 0, 0];
  for (let k = 0; k < reaches; k++) {
    const i = k * RIVER_STRIDE;
    const lonA = rivers[i], latA = rivers[i + 1];
    const lonC = lonA + wrapPi(rivers[i + 2] - lonA), latC = rivers[i + 3];
    const lonB = lonA + wrapPi(rivers[i + 4] - lonA), latB = rivers[i + 5];
    const hw = riverHalfWidth(Math.max(rivers[i + 6], rivers[i + 7]), RIVER_MAX_WIDTH, width);
    const reach = hw + riverValley(hw, width) + 0.05;
    const wander = RIVER_MEANDER * width / 1024;
    const pad = (reach + wander + 0.75) * cell;
    const j0 = Math.max(0, Math.floor(((Math.min(latA, latC, latB) - pad) / Math.PI + 0.5) * height));
    const j1 = Math.min(height - 1, Math.floor(((Math.max(latA, latC, latB) + pad) / Math.PI + 0.5) * height));
    for (let j = j0; j <= j1; j++) {
      const lat = ((j + 0.5) / height - 0.5) * Math.PI;
      const cosC = Math.cos(lat);
      if (cosC < 0.04) continue;   // (the last rows at the poles: ice)
      const ay = (latA - lat) / cell, cy = (latC - lat) / cell, by = (latB - lat) / cell;
      const i0 = Math.floor(((Math.min(lonA, lonC, lonB) - pad / cosC) / TAU + 0.5) * width);
      const i1 = Math.min(i0 + width - 1, Math.floor(((Math.max(lonA, lonC, lonB) + pad / cosC) / TAU + 0.5) * width));
      const corner = Math.hypot(0.5 * cosC, 0.5);
      for (let x = i0; x <= i1; x++) {
        const lon = ((x + 0.5) / width - 0.5) * TAU;
        const k1 = cosC / cell;
        const dist = reachDistance((lonA - lon) * k1, ay, (lonC - lon) * k1, cy, (lonB - lon) * k1, by, d);
        if (dist - corner > reach + wander) continue;
        const texel = j * width + ((x % width) + width) % width;
        if (dist - corner > reach) {
          if (!heads[texel * 4 + 3]) heads[texel * 4 + 3] = -1;
          continue;
        }
        if (found === cap) {
          cap *= 2;
          const t = new Int32Array(cap); t.set(cTexel); cTexel = t;
          const r = new Int32Array(cap); r.set(cReach); cReach = r;
          const f = new Float32Array(cap); f.set(cDist); cDist = f;
        }
        cTexel[found] = texel; cReach[found] = k; cDist[found] = dist;
        count[texel + 1]++;
        found++;
      }
    }
  }
  // group by texel, nearest first, the lists cut to RIVER_LIST
  for (let t = 0; t < n; t++) count[t + 1] += count[t];
  const slot = new Int32Array(found), fill = count.slice(0, n);
  for (let c = 0; c < found; c++) {
    const t = cTexel[c];
    let p = fill[t]++;
    for (; p > count[t] && cDist[slot[p - 1]] > cDist[c]; p--) slot[p] = slot[p - 1];
    slot[p] = c;
  }
  let entries = 0;
  for (let t = 0; t < n; t++) entries += Math.min(count[t + 1] - count[t], RIVER_LIST);
  const rows = Math.max(1, Math.ceil(entries * 2 / width));
  const data = new Float32Array(width * rows * 4);
  let at = 0;
  for (let t = 0; t < n; t++) {
    const len = Math.min(count[t + 1] - count[t], RIVER_LIST);
    if (!len) continue;
    heads[t * 4 + 2] = at;
    heads[t * 4 + 3] = len;
    for (let e = 0; e < len; e++, at += 2) {
      const i = cReach[slot[count[t] + e]] * RIVER_STRIDE;
      const o = at * 4;
      for (let v = 0; v < 8; v++) data[o + v] = rivers[i + v];
    }
  }
  return { data, width, height: rows };
}

/**
 * The nearest river at a point of the river map (CPU mirror of the GLSL
 * simRiver). heads, data: see rasterizeRivers; u, v: map coordinates 0..1. out: [distance beyond the bank,
 * distance to the centre line, half-width (cells), strength]; the first is
 * 1e3 when no river is near.
 */
export function riverLookup(heads, data, width, height, u, v, widthScale, out) {
  out[0] = 1e3; out[1] = 1e3; out[2] = 0; out[3] = 0;
  const tx = Math.min(width - 1, Math.max(0, Math.floor(u * width)));
  const ty = Math.min(height - 1, Math.max(0, Math.floor(v * height)));
  const head = (ty * width + tx) * 4;
  const len = heads[head + 3];
  if (!(len > 0)) return out;
  const lon = (u - 0.5) * TAU, lat = (v - 0.5) * Math.PI;
  const kx = Math.cos(lat) * width / TAU, ky = width / TAU;
  const base = heads[head + 2] * 4;
  for (let e = 0; e < len; e++) {
    const o = base + e * 8;
    const dist = reachDistance(
      wrapPi(data[o] - lon) * kx, (data[o + 1] - lat) * ky,
      wrapPi(data[o + 2] - lon) * kx, (data[o + 3] - lat) * ky,
      wrapPi(data[o + 4] - lon) * kx, (data[o + 5] - lat) * ky, _d);
    const s = data[o + 6] + (data[o + 7] - data[o + 6]) * _d[1];
    const hw = riverHalfWidth(s, widthScale, width);
    if (dist - hw < out[0]) { out[0] = dist - hw; out[1] = dist; out[2] = hw; out[3] = s; }
  }
  return out;
}
const _d = [0, 0, 0, 0];
