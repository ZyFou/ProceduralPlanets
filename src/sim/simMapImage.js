import { BIOMES } from '../engine/sim/Climate.js';
import { frameBiomes, decodeTemp, decodePrecip, ELEV_UNITS } from '../engine/sim/simBake.js';

// 2D views of a simulation frame (latitude / longitude maps, north up).

export const SIM_MAP_LAYERS = [
  { id: 'elevation', label: 'Relief' },
  { id: 'plates', label: 'Plates' },
  { id: 'temperature', label: 'Heat' },
  { id: 'rain', label: 'Rain' },
  { id: 'biomes', label: 'Biomes' },
];

const ELEV = [[-6, [8, 20, 60]], [-3, [20, 60, 120]], [-0.2, [70, 140, 190]], [0, [110, 180, 210]], [0.001, [60, 110, 50]], [0.5, [110, 140, 70]], [1.5, [170, 160, 100]], [3, [140, 110, 90]], [5, [200, 195, 190]], [8, [255, 255, 255]]];
const TEMP = [[-30, [230, 230, 255]], [-10, [120, 140, 230]], [0, [90, 190, 210]], [10, [110, 200, 110]], [20, [240, 220, 90]], [30, [220, 80, 50]]];
const RAIN = [[0, [230, 210, 160]], [300, [200, 200, 120]], [800, [110, 180, 110]], [1600, [40, 120, 150]], [3500, [20, 30, 110]]];
const BOUNDARY = [null, [255, 70, 60], [70, 150, 255], [250, 215, 60]];

const _c = [0, 0, 0];
function ramp(stops, v) {
  let i = 1;
  while (i < stops.length - 1 && v > stops[i][0]) i++;
  const a = stops[i - 1], b = stops[i];
  const t = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0])));
  _c[0] = a[1][0] + (b[1][0] - a[1][0]) * t;
  _c[1] = a[1][1] + (b[1][1] - a[1][1]) * t;
  _c[2] = a[1][2] + (b[1][2] - a[1][2]) * t;
  return _c;
}

/** Paint a layer of `frame` into `canvas` (resized to the frame). */
export function drawSimMap(canvas, frame, layer = 'elevation') {
  const { width: w, height: h } = frame;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const context = canvas.getContext('2d');
  const image = context.createImageData(w, h);
  const px = image.data;
  const biomes = layer === 'biomes' ? frameBiomes(frame) : null;
  const { elevation, climate, precip, plates, boundaries } = frame;
  const shade = w / 512;
  for (let y = 0; y < h; y++) {
    const row = (h - 1 - y) * w;   // the maps' row 0 is the south pole
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const e = elevation[i] / ELEV_UNITS;
      let c, k = 1;
      if (layer === 'plates') {
        const p = plates[i];
        const b = boundaries[i];
        if (b) c = BOUNDARY[b];
        else {
          _c[0] = (p * 67) % 200 + 40; _c[1] = (p * 131) % 200 + 40; _c[2] = (p * 43) % 200 + 40;
          if (e > 0) { _c[0] = _c[0] * 0.6 + 90; _c[1] = _c[1] * 0.6 + 90; _c[2] = _c[2] * 0.6 + 90; }
          c = _c;
        }
      } else if (layer === 'temperature') {
        c = ramp(TEMP, decodeTemp(climate[i * 4]) - 6.5 * Math.max(e, 0));
        if (e <= 0) k = 0.7;
      } else if (layer === 'rain') {
        c = ramp(RAIN, decodePrecip(precip[i]));
        if (e <= 0) k = 0.6;
      } else if (layer === 'biomes' && biomes[i] !== 0) {
        c = BIOMES[biomes[i]].color;
      } else {
        c = ramp(ELEV, e);
        if (layer === 'elevation') {
          // light from the west
          const l = elevation[i - (x > 0 ? 1 : 0)], r = elevation[i + (x < w - 1 ? 1 : 0)];
          k = 1 + Math.max(-0.5, Math.min(0.5, (l - r) / ELEV_UNITS * (e > 0 ? 1.2 : 0.15) * shade));
          const river = climate[i * 4 + 3] / 255;
          if (river > 0.3 && e > 0) { const t = (river - 0.3) * 0.9; _c[0] += (40 - _c[0]) * t; _c[1] += (110 - _c[1]) * t; _c[2] += (200 - _c[2]) * t; }
        }
      }
      const o = (y * w + x) * 4;
      px[o] = c[0] * k; px[o + 1] = c[1] * k; px[o + 2] = c[2] * k; px[o + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
}
