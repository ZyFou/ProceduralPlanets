import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Dices, Download, Pause, Play, SkipForward } from 'lucide-react';
import { translate } from '../i18n/locale.js';
import { useLocale } from '../i18n/useLocale.js';
import { Section, SelectRow, Slider } from '../components/controls.jsx';
import SlidingIndicator from '../components/ui/SlidingIndicator.jsx';
import { drawSimMap, SIM_MAP_LAYERS } from './simMapImage.js';
import './simulation.css';

// The "Simulated" terrain source: settings of the simulation, its run, the
// timeline of the planet's history and maps of what was simulated.

const PHASES = {
  tectonics: 'Moving the plates',
  relief: 'Raising the relief',
  climate: 'Winds and rain',
  erosion: 'Carving the rivers',
  bake: 'Drawing the maps',
};
const QUALITY = [
  { value: 'draft', label: 'Draft (fast)' },
  { value: 'standard', label: 'Standard' },
  { value: 'high', label: 'High (slow)' },
];
const EVENTS = { collision: 'Continents collide', rift: 'A continent rifts apart', subducted: 'A plate is swallowed' };

const years = (t) => (t >= 1000 ? `${(t / 1000).toFixed(2)} ${translate('billion years')}` : `${Math.round(t)} ${translate('million years')}`);

function Stat({ label, value }) {
  return <div className="sim-stat"><span>{translate(label)}</span><strong>{value}</strong></div>;
}

export default function SimulationPanel({ session }) {
  useLocale();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [layer, setLayer] = useState('elevation');
  const canvasRef = useRef(null);
  const { settings: s, status } = state;
  const running = status === 'running';
  const busy = running || status === 'loading';
  const set = (key) => (value) => session.setSettings({ [key]: value });
  const frame = session.current;

  // the map follows the planet: redrawn at most once per animation frame
  useEffect(() => {
    if (!frame || !canvasRef.current) return undefined;
    const id = requestAnimationFrame(() => { if (canvasRef.current) drawSimMap(canvasRef.current, frame, layer); });
    return () => cancelAnimationFrame(id);
  }, [frame, layer, state.revision]);

  const preview = status === 'ready' && state.key !== state.keptKey;
  const stats = frame?.stats;
  const events = session.bake?.events ?? [];
  const now = frame?.t ?? state.t;

  const download = () => {
    const bytes = session.encoded;
    if (!bytes) return;
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `planet-${s.seed}.ppsim`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <>
      <Section title={translate("Simulation")}>
        <p className="terrain-source-note">{translate("Plates drift, collide and rift, rivers carve the ranges and the winds set the climate. A finished planet is stored and loads instantly.")}</p>
        <div className="sim-seed">
          <label className="ctl-label" htmlFor="sim-seed">{translate("Seed")}</label>
          <input id="sim-seed" className="ctl-val" inputMode="numeric" value={s.seed} disabled={busy}
            onChange={(e) => { const v = parseInt(e.target.value.replace(/\D/g, '') || '0', 10); session.setSettings({ seed: Math.min(v, 4294967295) }); }} />
          <button type="button" className="sim-icon-btn" disabled={busy} onClick={() => session.setSettings({ seed: Math.floor(Math.random() * 1e9) })} title={translate("Random seed")} aria-label={translate("Random seed")}><Dices size={14} aria-hidden /></button>
        </div>
        <Slider label="Plates" value={s.plates} min={4} max={24} step={1} digits={0} onChange={set('plates')} title="Tectonic plates at the start" />
        <Slider label="Duration (million years)" value={s.duration} min={100} max={2000} step={50} digits={0} onChange={set('duration')} title="How long the plates move before the planet is drawn" />
        <Slider label="Land" value={s.land} min={0.1} max={0.6} step={0.01} onChange={set('land')} title="Share of the surface above the sea" />
        <Slider label="Plate speed" value={s.plateSpeed} min={0.4} max={2} step={0.05} onChange={set('plateSpeed')} title="1 = Earth's plates (a few centimetres a year)" />
        <Slider label="Erosion" value={s.erosion} min={0} max={2} step={0.05} onChange={set('erosion')} title="How hard rivers and weather wear the relief down" />
        <Slider label="Temperature (°C)" value={s.temperature} min={-15} max={15} step={0.5} digits={1} onChange={set('temperature')} title="Warmer or colder than Earth" />
        <Slider label="Rainfall" value={s.rainfall} min={0.4} max={2} step={0.05} onChange={set('rainfall')} title="1 = Earth's mean rainfall" />
        <SelectRow label="Quality" value={s.quality} options={QUALITY} onChange={set('quality')} title="Resolution of the plates and of the final maps" />
        <div className="sim-actions">
          {running
            ? <button type="button" className="action-btn danger" onClick={() => session.cancel()}>{translate("Cancel")}</button>
            : <button type="button" className={`action-btn${session.stale || status === 'idle' ? ' primary' : ''}`} disabled={status === 'loading'} onClick={() => session.run()}>{translate(state.key ? "Run again" : "Run simulation")}</button>}
          <button type="button" className="sim-icon-btn" disabled={busy || !session.encoded} onClick={download} title={translate("Download the planet's maps (.ppsim)")} aria-label={translate("Download the planet's maps (.ppsim)")}><Download size={14} aria-hidden /></button>
        </div>
        {busy && (
          <div className="sim-progress" role="status">
            <div className="sim-progress-track"><div className="sim-progress-fill" style={{ width: `${Math.round(state.progress * 100)}%` }} /></div>
            <span>{status === 'loading' ? translate("Loading the planet…") : `${translate(PHASES[state.phase] ?? 'Simulating')} · ${years(state.t)}`}</span>
          </div>
        )}
        {status === 'error' && <p className="sim-error" role="alert">{translate("The simulation failed.")} {state.error}</p>}
        {!busy && status === 'ready' && session.stale && <p className="terrain-source-note">{translate("Settings changed: run the simulation to see them.")}</p>}
        {preview && (
          <div className="sim-preview" role="status">
            <span>{translate("Preview: this planet is not saved in the project yet.")}</span>
            <div className="sim-actions">
              <button type="button" className="action-btn primary" onClick={() => session.keep()}>{translate("Keep this planet")}</button>
              {state.keptKey && <button type="button" className="action-btn" onClick={() => session.discard()}>{translate("Discard")}</button>}
            </div>
          </div>
        )}
      </Section>

      {(state.frameCount > 0 || frame) && (
        <Section title={translate("History")}>
          <div className="sim-timeline">
            <button type="button" className="sim-icon-btn" disabled={running || !state.frameCount} onClick={() => (state.playing ? session.pause() : session.play())} title={translate(state.playing ? "Pause" : "Play the planet's history")} aria-label={translate(state.playing ? "Pause" : "Play the planet's history")}>
              {state.playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}
            </button>
            <input type="range" className="sim-scrub" aria-label={translate("Time")} min={0} max={state.frameCount} step={1} disabled={running || !state.frameCount}
              value={state.index ?? state.frameCount}
              onChange={(e) => { session.pause(); const i = parseInt(e.target.value, 10); session.show(i >= state.frameCount ? null : i); }} />
            <button type="button" className="sim-icon-btn" disabled={running || state.index === null} onClick={() => { session.pause(); session.show(null); }} title={translate("Jump to the finished planet")} aria-label={translate("Jump to the finished planet")}><SkipForward size={14} aria-hidden /></button>
          </div>
          <div className="sim-time">{years(now)}{!running && state.index === null && status === 'ready' ? ` · ${translate("finished planet")}` : ''}</div>
          <div className="sim-layers has-slider" role="group" aria-label={translate("Map")}>
            <SlidingIndicator selector="button.active" />
            {SIM_MAP_LAYERS.map((item) => (
              <button key={item.id} type="button" className={layer === item.id ? 'active' : ''} onClick={() => setLayer(item.id)}>{translate(item.label)}</button>
            ))}
          </div>
          <canvas ref={canvasRef} className="sim-map" width={384} height={192} aria-label={translate("Map of the simulated planet")} />
          {layer === 'plates' && <div className="sim-legend"><i style={{ background: '#ff463c' }} />{translate("converging")}<i style={{ background: '#4696ff' }} />{translate("spreading")}<i style={{ background: '#fad73c' }} />{translate("sliding")}</div>}
          {stats && (
            <div className="sim-stats">
              <Stat label="Land" value={`${Math.round(stats.land * 100)}%`} />
              <Stat label="Plates" value={stats.plates} />
              <Stat label="Highest peak" value={`${stats.peak.toFixed(1)} km`} />
              <Stat label="Mean temperature" value={`${stats.meanTemp.toFixed(1)} °C`} />
              <Stat label="Ice cover" value={`${Math.round(stats.ice * 100)}%`} />
              <Stat label="Rain on land" value={`${Math.round(stats.landRain)} mm`} />
            </div>
          )}
        </Section>
      )}

      {!running && events.length > 0 && (
        <Section title={translate("Events")} defaultOpen={false}>
          <ul className="sim-events">
            {events.map((event, i) => (
              <li key={i} className={event.t <= now + 0.5 ? '' : 'future'}><span>{Math.round(event.t)} {translate("Myr")}</span>{translate(EVENTS[event.type] ?? event.type)}</li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
