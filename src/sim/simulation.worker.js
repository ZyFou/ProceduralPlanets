import { runSimulation } from '../engine/sim/PlanetSimulation.js';
import { encodeSimBake } from '../engine/sim/simBake.js';

// Runs one planet simulation off the main thread. The page posts
// { settings }; this posts progress, keyframes and the final bake (typed
// arrays are transferred, not copied). Cancelling = terminating the worker.

const buffersOf = (frame) => [frame.elevation, frame.ruggedness, frame.climate, frame.precip, frame.plates, frame.boundaries]
  .map((a) => a.buffer);

self.onmessage = ({ data }) => {
  try {
    // the keyframes, compressed as they come: the timeline of a kept planet
    const timeline = [];
    let lastProgress = 0;
    for (const event of runSimulation(data.settings)) {
      if (event.type === 'progress') {
        const now = performance.now();
        if (now - lastProgress < 50 && event.progress < 1) continue;
        lastProgress = now;
        self.postMessage(event);
      } else if (event.type === 'frame') {
        timeline.push(encodeSimBake(event.frame));
        self.postMessage(event, buffersOf(event.frame));
      } else if (event.type === 'done') {
        self.postMessage({ type: 'done', bake: event.bake, encoded: event.encoded, timeline },
          [...buffersOf(event.bake), event.encoded.buffer, ...timeline.map((t) => t.buffer)]);
      }
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error?.message ?? String(error) });
  }
};
