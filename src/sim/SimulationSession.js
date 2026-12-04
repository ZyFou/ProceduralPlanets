import { normalizeSimSettings, simulationKey, SIM_DEFAULTS } from '../engine/sim/PlanetSimulation.js';
import { decodeSimBake } from '../engine/sim/simBake.js';
import { loadSimBake, saveSimBake } from './simBakeCache.js';

// ============================================================================
// The studio's simulated-terrain session: runs simulations in a worker,
// shows their keyframes and final bake on the planet, and keeps validated
// planets on the device so they load without being simulated again.
//
//   draft settings --run--> preview (keyframes + bake) --keep--> the project
//
// A project stores { ...settings, key } in terrain.simulation; the bake
// itself lives in the device cache (simBakeCache.js) under that key. A bake
// missing from the cache is simulated again: same settings, same planet.
//
// State is replaced, never mutated (useSyncExternalStore).
// ============================================================================

const PLAY_MS = 110;

const idle = (settings) => ({
  /** idle | loading | running | ready | error */
  status: 'idle',
  /** Draft settings (the panel's sliders). */
  settings,
  phase: null,
  progress: 0,
  /** Simulated time reached by the run in progress (Myr). */
  t: 0,
  /** Keyframes of the planet on screen, oldest first. */
  frameCount: 0,
  /** Key of the simulation on screen (null: none). */
  key: null,
  /** Key the project holds (null: none kept yet). */
  keptKey: null,
  /** Keyframe shown on the planet; null = the finished planet. */
  index: null,
  playing: false,
  error: null,
  /** Bumped when what frameAt() returns may have changed. */
  revision: 0,
});

export class SimulationSession {
  /**
   * @param {object} options
   *   getPlanet()            the Planet to draw on
   *   onKeep(simulation)     a simulation became the project's planet: { ...settings, key }
   */
  constructor({ getPlanet, onKeep }) {
    this.getPlanet = getPlanet;
    this.onKeep = onKeep;
    this.state = idle(normalizeSimSettings(SIM_DEFAULTS));
    this._listeners = new Set();
    this._frames = [];        // decoded keyframes, or their encoded bytes until first shown
    this._bake = null;
    this._encoded = null;
    this._timeline = null;    // encoded keyframes of the bake (what keep() stores)
    this._kept = null;        // the project's terrain.simulation
    this._worker = null;
    this._token = 0;
    this._timer = 0;
  }

  subscribe = (listener) => {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  };

  getSnapshot = () => this.state;

  _set(patch) {
    this.state = { ...this.state, ...patch };
    for (const listener of this._listeners) listener();
  }

  /** The bake on screen (null while none is finished). */
  get bake() { return this._bake; }

  /** Keyframe i, decoded on first use. */
  frameAt(i) {
    let frame = this._frames[i];
    if (frame instanceof Uint8Array) frame = this._frames[i] = decodeSimBake(frame);
    return frame ?? null;
  }

  /** What the planet shows: a keyframe, or the bake. */
  get current() {
    return this.state.index === null ? this._bake : this.frameAt(this.state.index);
  }

  /** True when the draft settings differ from the simulation on screen. */
  get stale() {
    return simulationKey(this.state.settings) !== this.state.key;
  }

  setSettings(patch) {
    this._set({ settings: normalizeSimSettings({ ...this.state.settings, ...patch }) });
  }

  /** Forget everything (another project is being opened). */
  reset() {
    this._stop();
    this.pause();
    this._token++;
    this._frames = [];
    this._bake = this._encoded = this._timeline = this._kept = null;
    this.state = idle(this.state.settings);
    this._set({});
  }

  /**
   * Show the project's simulated planet. `simulation`: its terrain.simulation
   * ({ ...settings, key }), or nothing when it has never been simulated:
   * then a first simulation runs with `fallback` settings and is kept.
   */
  async open(simulation, fallback = {}) {
    this._kept = simulation ?? null;
    if (!simulation) {
      this._set({ keptKey: null });
      if (this.state.status === 'running' || this._bake) return;
      this._set({ settings: normalizeSimSettings({ ...SIM_DEFAULTS, ...fallback }) });
      this.run({ keep: true });
      return;
    }
    const key = simulationKey(simulation);
    this._set({ keptKey: key });
    if (this.state.key === key && this._bake) return;
    if (this.state.status === 'running' && simulationKey(this.state.settings) === key) return;
    this._stop();
    this.pause();
    const token = ++this._token;
    this._set({ status: 'loading', error: null, settings: normalizeSimSettings(simulation) });
    if (simulation.key && simulation.key !== key) {
      // simulated by an older version of the model (no rivers, for one):
      // the same settings again, kept in its place
      this.run({ keep: true });
      return;
    }
    const record = await loadSimBake(key);
    if (token !== this._token) return;
    if (record) {
      try {
        this._show(decodeSimBake(record.encoded), record.encoded, record.timeline ?? [], [...(record.timeline ?? [])]);
        return;
      } catch { /* a damaged record: simulate again */ }
    }
    this.run({ keep: true });
  }

  // a finished simulation goes on screen
  _show(bake, encoded, timeline, frames) {
    this._bake = bake;
    this._encoded = encoded;
    this._timeline = timeline;
    this._frames = frames;
    this.getPlanet()?.setSimulation(bake);
    this._set({
      status: 'ready', key: bake.key ?? simulationKey(bake.settings ?? this.state.settings), index: null, playing: false,
      frameCount: frames.length, progress: 1, phase: null, t: bake.t ?? 0, error: null, revision: this.state.revision + 1,
    });
  }

  /** Simulate the draft settings. keep: make the result the project's planet at once. */
  run({ keep = false } = {}) {
    this._stop();
    this.pause();
    const token = ++this._token;
    const settings = this.state.settings;
    const previous = { bake: this._bake, frames: this._frames };
    this._frames = [];
    this._set({ status: 'running', phase: 'tectonics', progress: 0, t: 0, frameCount: 0, index: null, error: null, revision: this.state.revision + 1 });
    const worker = new Worker(new URL('./simulation.worker.js', import.meta.url), { type: 'module' });
    this._worker = worker;
    this._previous = previous;
    const fail = (message) => {
      if (token !== this._token) return;
      this._stop();
      this._frames = previous.frames;
      this.getPlanet()?.setSimulation(previous.bake);
      this._set({ status: 'error', error: message, frameCount: previous.frames.length, index: null, revision: this.state.revision + 1 });
    };
    worker.onerror = (event) => fail(event.message || 'The simulation stopped unexpectedly.');
    worker.onmessage = ({ data }) => {
      if (token !== this._token) return;
      if (data.type === 'progress') {
        this._set({ phase: data.phase, progress: data.progress, t: data.t });
      } else if (data.type === 'frame') {
        // the planet follows the simulation as it runs
        this._frames.push(data.frame);
        this.getPlanet()?.setSimulation(data.frame);
        this._set({ frameCount: this._frames.length, index: this._frames.length - 1, t: data.frame.t, revision: this.state.revision + 1 });
      } else if (data.type === 'done') {
        this._stop();
        this._previous = null;
        this._show(data.bake, data.encoded, data.timeline, this._frames);
        if (keep || !this._kept) this.keep();
      } else if (data.type === 'error') {
        fail(data.message);
      }
    };
    worker.postMessage({ settings });
  }

  /** Stop the run in progress; the planet returns to what it showed before. */
  cancel() {
    if (this.state.status !== 'running') return;
    const previous = this._previous ?? { bake: null, frames: [] };
    this._stop();
    this._token++;
    this._frames = previous.frames;
    this._bake = previous.bake;
    this.getPlanet()?.setSimulation(previous.bake);
    this._set({ status: previous.bake ? 'ready' : 'idle', frameCount: previous.frames.length, index: null, phase: null, progress: 0, revision: this.state.revision + 1 });
  }

  _stop() {
    this._worker?.terminate();
    this._worker = null;
  }

  /** The simulation on screen becomes the project's planet (and is stored on the device). */
  async keep() {
    if (!this._bake || !this._encoded) return;
    const key = this.state.key;
    const simulation = { ...normalizeSimSettings(this._bake.settings ?? this.state.settings), key };
    this._kept = simulation;
    this._set({ keptKey: key });
    this.onKeep?.(simulation);
    try {
      await saveSimBake(key, this._encoded, this._timeline ?? []);
    } catch {
      // (private browsing, storage full: the planet is simulated again next time)
    }
  }

  /** Back to the project's planet. */
  discard() {
    if (!this._kept) return;
    this._bake = null;
    this.open(this._kept);
  }

  /** Show keyframe `index` on the planet (null: the finished planet). */
  show(index) {
    if (this.state.status === 'running') return;
    const next = index === null || index >= this._frames.length ? null : Math.max(0, index);
    const frame = next === null ? this._bake : this.frameAt(next);
    if (!frame) return;
    this.getPlanet()?.setSimulation(frame);
    this._set({ index: next, revision: this.state.revision + 1 });
  }

  play() {
    if (this.state.status !== 'ready' || !this._frames.length) return;
    this.pause();
    if (this.state.index === null) this.show(0);
    this._set({ playing: true });
    this._timer = setInterval(() => {
      const next = (this.state.index ?? this._frames.length) + 1;
      if (next >= this._frames.length) { this.show(null); this.pause(); } else this.show(next);
    }, PLAY_MS);
  }

  pause() {
    clearInterval(this._timer);
    this._timer = 0;
    if (this.state.playing) this._set({ playing: false });
  }

  /** The compressed bake on screen (to save as a file), or null. */
  get encoded() { return this._encoded; }

  dispose() {
    this._stop();
    this.pause();
    this._listeners.clear();
  }
}
