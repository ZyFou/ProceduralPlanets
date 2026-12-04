// Deterministic randomness for the simulation: a seeded PRNG and a seeded 3D
// gradient noise (plain doubles: the simulation runs on the CPU only, so it
// need not match the shaders' float32 hashes).

export function createRng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (a, b) => a + (b - a) * next();
  next.int = (n) => Math.floor(next() * n);
  /** Uniform random unit vector. */
  next.unit = (out = [0, 0, 0]) => {
    const z = next() * 2 - 1, a = next() * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - z * z));
    out[0] = r * Math.cos(a); out[1] = z; out[2] = r * Math.sin(a);
    return out;
  };
  return next;
}

const GRAD = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1], [1, 1, 0], [0, -1, 1], [-1, 1, 0], [0, -1, -1],
];

/** Seeded Perlin noise: noise(x, y, z) in about [-1, 1]. */
export function createNoise(seed) {
  const rng = createRng(seed);
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = rng.int(i + 1);
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const dot = (h, x, y, z) => { const g = GRAD[h & 15]; return g[0] * x + g[1] * y + g[2] * z; };

  function noise(x, y, z) {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    x -= X; y -= Y; z -= Z;
    const xi = X & 255, yi = Y & 255, zi = Z & 255;
    const u = x * x * x * (x * (x * 6 - 15) + 10);
    const v = y * y * y * (y * (y * 6 - 15) + 10);
    const w = z * z * z * (z * (z * 6 - 15) + 10);
    const A = perm[xi] + yi, AA = perm[A] + zi, AB = perm[A + 1] + zi;
    const B = perm[xi + 1] + yi, BA = perm[B] + zi, BB = perm[B + 1] + zi;
    const x00 = dot(perm[AA], x, y, z) + (dot(perm[BA], x - 1, y, z) - dot(perm[AA], x, y, z)) * u;
    const x10 = dot(perm[AB], x, y - 1, z) + (dot(perm[BB], x - 1, y - 1, z) - dot(perm[AB], x, y - 1, z)) * u;
    const x01 = dot(perm[AA + 1], x, y, z - 1) + (dot(perm[BA + 1], x - 1, y, z - 1) - dot(perm[AA + 1], x, y, z - 1)) * u;
    const x11 = dot(perm[AB + 1], x, y - 1, z - 1) + (dot(perm[BB + 1], x - 1, y - 1, z - 1) - dot(perm[AB + 1], x, y - 1, z - 1)) * u;
    const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
    return y0 + (y1 - y0) * w;
  }

  /** Fractal sum, normalised to about [-1, 1]. */
  noise.fbm = (x, y, z, octaves = 4, lacunarity = 2.03, gain = 0.5) => {
    let sum = 0, amp = 1, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * noise(x, y, z);
      norm += amp;
      amp *= gain;
      // rotate between octaves: no lattice-aligned streaks
      const rx = (-0.8 * y - 0.6 * z) * lacunarity, ry = (0.8 * x + 0.36 * y - 0.48 * z) * lacunarity;
      z = (0.6 * x - 0.48 * y + 0.64 * z) * lacunarity; x = rx; y = ry;
    }
    return sum / norm;
  };

  /** Ridged fractal in about [0, 1]: sharp crests, detail piled on the ridgelines. */
  noise.ridged = (x, y, z, octaves = 4, lacunarity = 2.03, gain = 0.5) => {
    let sum = 0, amp = 1, norm = 0, weight = 1;
    for (let i = 0; i < octaves; i++) {
      let r = 1 - Math.abs(noise(x, y, z));
      r *= r * weight;
      weight = Math.min(1, Math.max(0, r * 1.6));
      sum += amp * r;
      norm += amp;
      amp *= gain;
      const rx = (-0.8 * y - 0.6 * z) * lacunarity, ry = (0.8 * x + 0.36 * y - 0.48 * z) * lacunarity;
      z = (0.6 * x - 0.48 * y + 0.64 * z) * lacunarity; x = rx; y = ry;
    }
    return sum / norm;
  };
  return noise;
}
