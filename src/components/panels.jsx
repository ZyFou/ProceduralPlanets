import { translateExternalMessage } from '../i18n/externalMessages.js';
import { translate } from '../i18n/locale.js';
import { useLocale } from '../i18n/useLocale.js';
import { useEffect, useState } from 'react';
import { CloudLightning, CloudRain, Plus, Sun, Tornado, Wind, X, Zap } from 'lucide-react';
import { Slider, Toggle, ColorRow, Section, SelectRow } from './controls.jsx';
import { PLANET_PRESETS, STAR_PRESETS, GAS_PRESETS } from '../engine/presets.js';
import { DEFAULT_STAR_BODY } from '../engine/star.js';
import { planetCodeSnippet } from '../project/codeSnippet.js';
import { normalizeWeatherSystem } from '../engine/weather.js';
import { fetchAddon, useAddon } from '../addons/addonPrefs.js';
import SlidingIndicator from './ui/SlidingIndicator.jsx';
import SimulationPanel from '../sim/SimulationPanel.jsx';

// One component per side-panel tab. Each receives (params, onParam) and, for
// the style panel, onPreset. Pure declarative mappings — no engine access.

// Trees are an addon (engine/addons.js): fetched the first time a planet with
// trees is approached, or right away when the user switches them on here.
// The Addons page (#/addons) can switch the addon off for this browser.
const loadTreesAddon = () => fetchAddon('trees');
const openAddonsPage = () => { window.location.hash = '/addons'; };

function TreesAddonNote({ enabled }) {
  const { status, enabled: addonOn } = useAddon('trees');
  if (!addonOn) return <p className="terrain-source-note">{translate("The trees addon is disabled on this device.")} <button type="button" onClick={openAddonsPage}>{translate("Open Addons")}</button></p>;
  if (status === 'loading') return <p className="terrain-source-note">{translate("Loading the trees addon…")}</p>;
  if (status === 'error') return <p className="terrain-source-note">{translate("The trees addon failed to load.")} <button type="button" onClick={loadTreesAddon}>{translate("Try again")}</button></p>;
  if (status === 'ready') return <p className="terrain-source-note">{translate("Trees addon loaded.")}</p>;
  return (
    <p className="terrain-source-note">
      {enabled ? translate("Trees are an addon: it downloads when you near the surface.") : translate("Trees are an addon: it downloads when you enable them.")}
      {enabled && <> <button type="button" onClick={loadTreesAddon}>{translate("Load now")}</button></>}
    </p>
  );
}

export function TerrainPanel({ params: p, onParam, terrain = { mode: 'procedural' }, onTerrainMode, onOpenNodes, simulation }) {
  useLocale();
  return (
    <>
      <Section title={translate("Terrain source")}>
        <div className="terrain-source-switch has-slider" role="group" aria-label={translate("Terrain source")}>
          <SlidingIndicator selector="button.active" />
          <button type="button" className={terrain.mode === 'procedural' ? 'active' : ''} onClick={() => onTerrainMode?.('procedural')}>{translate("Procedural")}</button>
          <button type="button" className={terrain.mode === 'nodes' ? 'active' : ''} onClick={() => terrain.mode === 'nodes' ? onOpenNodes?.() : onTerrainMode?.('nodes')}>{translate("Nodes")}</button>
          <button type="button" className={terrain.mode === 'simulated' ? 'active' : ''} onClick={() => terrain.mode !== 'simulated' && onTerrainMode?.('simulated')} title={translate("Plate tectonics, erosion and climate simulated over geological time")}>{translate("Simulated")}</button>
        </div>
        {terrain.mode === 'nodes' && <p className="terrain-source-note">{translate("The node graph controls the relief.")} <button type="button" onClick={onOpenNodes}>{translate("Open graph editor")}</button></p>}
      </Section>
      {terrain.mode === 'simulated' && simulation && <SimulationPanel session={simulation} />}
      <Section title={translate("Planet")}>
        <Slider param="radius" label={translate("Radius")} value={p.radius} min={600} max={6000} step={50} digits={0} onChange={(v) => onParam('radius', v)} />
        <Slider param="heightScale" label={translate("Height scale")} value={p.heightScale} min={20} max={400} step={5} digits={0} onChange={(v) => onParam('heightScale', v)} />
        <Slider param="seaLevel" label={translate("Sea level")} value={p.seaLevel} min={0} max={0.9} step={0.01} onChange={(v) => onParam('seaLevel', v)} />
        <Slider param="unitScale" label={translate("World scale")} value={p.unitScale} min={10} max={1000} step={10} digits={0} onChange={(v) => onParam('unitScale', v)} title={translate("Metres per world unit: sizes the trees, the surf and the surface walk")} />
      </Section>
      {terrain.mode === 'procedural' && <><Section title={translate("Noise")}>
        <Slider param="noiseScale" label={translate("Scale")} value={p.noiseScale} min={0.5} max={8} step={0.1} digits={1} onChange={(v) => onParam('noiseScale', v)} />
        <Slider param="octaves" label={translate("Octaves")} value={p.octaves} min={3} max={8} step={1} digits={0} onChange={(v) => onParam('octaves', v)} title={translate("Rebuilds the shaders")} />
        <Slider param="persistence" label={translate("Persistence")} value={p.persistence} min={0.3} max={0.7} step={0.01} onChange={(v) => onParam('persistence', v)} />
        <Slider param="lacunarity" label={translate("Lacunarity")} value={p.lacunarity} min={1.5} max={3} step={0.05} onChange={(v) => onParam('lacunarity', v)} />
        <Slider param="warp" label={translate("Warp")} value={p.warp} min={0} max={2} step={0.05} onChange={(v) => onParam('warp', v)} />
        <Slider param="continents" label={translate("Continents")} value={p.continents} min={0} max={1} step={0.05} onChange={(v) => onParam('continents', v)} title={translate("Shapes broad ocean basins and coherent landmasses")} />
      </Section>
      <Section title={translate("Mountains & craters")}>
        <Slider param="ridge" label={translate("Ridge")} value={p.ridge} min={0} max={1.5} step={0.05} onChange={(v) => onParam('ridge', v)} />
        <Slider param="mountainScale" label={translate("Ridge scale")} value={p.mountainScale} min={1} max={6} step={0.1} digits={1} onChange={(v) => onParam('mountainScale', v)} />
        <Slider param="craters" label={translate("Craters")} value={p.craters} min={0} max={1} step={0.05} onChange={(v) => onParam('craters', v)} />
        <Slider param="craterScale" label={translate("Crater scale")} value={p.craterScale} min={2} max={16} step={0.5} digits={1} onChange={(v) => onParam('craterScale', v)} />
        <Slider param="erosion" label={translate("Erosion")} value={p.erosion} min={0} max={1} step={0.05} onChange={(v) => onParam('erosion', v)} title={translate("Wears steep flanks into smooth slopes and cuts drainage gullies; crests keep their detail")} />
      </Section>
      </>}
      {/* (no param tags: these are the Noise section's parameters, shown again) */}
      {terrain.mode === 'simulated' && <Section title={translate("Fine relief")}>
        <p className="terrain-source-note">{translate("Relief finer than the simulation's maps: rugged where the crust was folded, faint on the plains.")}</p>
        <Slider label={translate("Octaves")} value={p.octaves} min={3} max={8} step={1} digits={0} onChange={(v) => onParam('octaves', v)} title={translate("Rebuilds the shaders")} />
        <Slider label={translate("Persistence")} value={p.persistence} min={0.3} max={0.7} step={0.01} onChange={(v) => onParam('persistence', v)} />
        <Slider label={translate("Lacunarity")} value={p.lacunarity} min={1.5} max={3} step={0.05} onChange={(v) => onParam('lacunarity', v)} />
        <Slider label={translate("Erosion")} value={p.erosion} min={0} max={1} step={0.05} onChange={(v) => onParam('erosion', v)} title={translate("Wears steep flanks into smooth slopes and cuts drainage gullies; crests keep their detail")} />
      </Section>}
    </>
  );
}

export function BiomesPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Climate")}>
        <Slider param="biomeAmount" label={translate("Biome amount")} value={p.biomeAmount} min={0} max={1} step={0.05} onChange={(v) => onParam('biomeAmount', v)} title={translate("0 = plain altitude bands, 1 = full temperature/moisture biome map")} />
        <Slider param="tempBias" label={translate("Temperature")} value={p.tempBias} min={-1} max={1} step={0.05} onChange={(v) => onParam('tempBias', v)} title={translate("Shifts the whole planet colder or hotter")} />
        <Slider param="moistureScale" label={translate("Moisture scale")} value={p.moistureScale} min={0.5} max={5} step={0.1} digits={1} onChange={(v) => onParam('moistureScale', v)} title={translate("Frequency of the wet/dry regions")} />
        <Slider param="biomeVariety" label={translate("Regional biomes")} value={p.biomeVariety} min={0} max={1} step={0.05} onChange={(v) => onParam('biomeVariety', v)} title={translate("Earth-like extras: temperate rainforest, red rock desert, salt pans, wetlands, alpine meadows")} />
        <Slider param="biomeNatural" label={translate("Natural colours")} value={p.biomeNatural} min={0} max={1} step={0.05} onChange={(v) => onParam('biomeNatural', v)} title={translate("Biomes grade into one another, vegetation thins with drought and altitude, coasts stay quiet (0 = flat biome colours)")} />
      </Section>
      <Section title={translate("Cold biomes")}>
        <ColorRow param="bioTundra" label={translate("Tundra (dry)")} value={p.bioTundra} onChange={(v) => onParam('bioTundra', v)} />
        <ColorRow param="bioSteppe" label={translate("Steppe (mid)")} value={p.bioSteppe} onChange={(v) => onParam('bioSteppe', v)} />
        <ColorRow param="bioTaiga" label={translate("Taiga (wet)")} value={p.bioTaiga} onChange={(v) => onParam('bioTaiga', v)} />
      </Section>
      <Section title={translate("Temperate biomes")}>
        <ColorRow param="bioShrub" label={translate("Shrubland (dry)")} value={p.bioShrub} onChange={(v) => onParam('bioShrub', v)} />
        <ColorRow param="colGrass" label={translate("Grassland (mid)")} value={p.colGrass} onChange={(v) => onParam('colGrass', v)} />
        <ColorRow param="colForest" label={translate("Forest (wet)")} value={p.colForest} onChange={(v) => onParam('colForest', v)} />
      </Section>
      <Section title={translate("Hot biomes")}>
        <ColorRow param="bioDesert" label={translate("Desert (dry)")} value={p.bioDesert} onChange={(v) => onParam('bioDesert', v)} />
        <ColorRow param="bioSavanna" label={translate("Savanna (mid)")} value={p.bioSavanna} onChange={(v) => onParam('bioSavanna', v)} />
        <ColorRow param="bioJungle" label={translate("Jungle (wet)")} value={p.bioJungle} onChange={(v) => onParam('bioJungle', v)} />
      </Section>
      <Section title={translate("Regional biomes")}>
        <ColorRow param="bioRainforest" label={translate("Temperate rainforest")} value={p.bioRainforest} onChange={(v) => onParam('bioRainforest', v)} />
        <ColorRow param="bioRockDesert" label={translate("Red rock desert")} value={p.bioRockDesert} onChange={(v) => onParam('bioRockDesert', v)} />
        <ColorRow param="bioSaltFlat" label={translate("Salt pans")} value={p.bioSaltFlat} onChange={(v) => onParam('bioSaltFlat', v)} />
        <ColorRow param="bioWetland" label={translate("Wetlands")} value={p.bioWetland} onChange={(v) => onParam('bioWetland', v)} />
        <ColorRow param="bioAlpine" label={translate("Alpine meadows")} value={p.bioAlpine} onChange={(v) => onParam('bioAlpine', v)} />
      </Section>
      <Section title={translate("Trees")}>
        <Toggle param="treesEnabled" label={translate("Enabled")} value={p.treesEnabled} onChange={(v) => { onParam('treesEnabled', v); if (v) loadTreesAddon(); }} />
        <TreesAddonNote enabled={p.treesEnabled} />
        <Slider param="treeDensity" label={translate("Density")} value={p.treeDensity} min={0} max={1} step={0.05} onChange={(v) => onParam('treeDensity', v)} title={translate("Forest cover where the climate allows trees (1 = closed canopy)")} />
        <Slider param="treeHeight" label={translate("Tree height")} value={p.treeHeight} min={4} max={60} step={1} digits={0} onChange={(v) => onParam('treeHeight', v)} title={translate("Mean tree height in metres (see World scale)")} />
        <Slider param="treeDistance" label={translate("Draw distance")} value={p.treeDistance} min={500} max={12000} step={250} digits={0} onChange={(v) => onParam('treeDistance', v)} title={translate("How far trees are drawn, in metres; they thin out with distance")} />
        <Slider param="treeWind" label={translate("Wind")} value={p.treeWind} min={0} max={3} step={0.1} digits={1} onChange={(v) => onParam('treeWind', v)} title={translate("Sway of the crowns and leaves")} />
        <ColorRow param="colTreeLeaf" label={translate("Broadleaf")} value={p.colTreeLeaf} onChange={(v) => onParam('colTreeLeaf', v)} />
        <ColorRow param="colTreeTropical" label={translate("Tropical")} value={p.colTreeTropical} onChange={(v) => onParam('colTreeTropical', v)} />
        <ColorRow param="colTreeConifer" label={translate("Conifer")} value={p.colTreeConifer} onChange={(v) => onParam('colTreeConifer', v)} />
        <ColorRow param="colTreePalm" label={translate("Palm")} value={p.colTreePalm} onChange={(v) => onParam('colTreePalm', v)} />
        <ColorRow param="colTreeBark" label={translate("Bark")} value={p.colTreeBark} onChange={(v) => onParam('colTreeBark', v)} />
      </Section>
    </>
  );
}

export function StylePanel({ params: p, onParam, onPreset }) {
  useLocale();
  return (
    <>
      <Section title={translate("Preset")}>
        <div className="preset-grid">
          {Object.entries(PLANET_PRESETS).map(([key, def]) => (
            <button key={key} type="button" className="preset-btn" onClick={() => onPreset(key)}>
              {translate(def.label)}
            </button>
          ))}
        </div>
      </Section>
      <Section title={translate("Lighting")}>
        <Slider param="sunAzimuth" label={translate("Sun azimuth")} value={p.sunAzimuth} min={0} max={360} step={1} digits={0} onChange={(v) => onParam('sunAzimuth', v)} />
        <Slider param="sunElevation" label={translate("Sun elevation")} value={p.sunElevation} min={-30} max={90} step={1} digits={0} onChange={(v) => onParam('sunElevation', v)} />
        <Slider param="sunIntensity" label={translate("Sun intensity")} value={p.sunIntensity} min={0.2} max={2.5} step={0.05} onChange={(v) => onParam('sunIntensity', v)} />
        <Slider param="ambient" label={translate("Sky light")} value={p.ambient} min={0} max={0.8} step={0.02} onChange={(v) => onParam('ambient', v)} title={translate("Diffuse light from the sky dome (fades out on the night side)")} />
        <Slider param="exposure" label={translate("Exposure")} value={p.exposure} min={0.3} max={3} step={0.05} onChange={(v) => onParam('exposure', v)} title={translate("Camera exposure before the filmic tone map")} />
      </Section>
      <Section title={translate("Atmosphere")}>
        <Toggle param="atmoEnabled" label={translate("Enabled")} value={p.atmoEnabled} onChange={(v) => onParam('atmoEnabled', v)} />
        <Slider param="atmoStrength" label={translate("Density")} value={p.atmoStrength} min={0} max={3} step={0.05} onChange={(v) => onParam('atmoStrength', v)} title={translate("Air density — 1 matches Earth's optical depth at any planet size")} />
        <Slider param="atmoHeight" label={translate("Height")} value={p.atmoHeight} min={0.01} max={0.12} step={0.005} digits={3} onChange={(v) => onParam('atmoHeight', v)} title={translate("Atmosphere thickness as a fraction of the radius")} />
        <Slider param="atmoHaze" label={translate("Haze")} value={p.atmoHaze} min={0} max={1} step={0.05} onChange={(v) => onParam('atmoHaze', v)} title={translate("Aerosols / dust (Mie scattering): whiter sky, sun halo")} />
        <ColorRow param="atmoColor" label={translate("Scattering tint")} value={p.atmoColor} onChange={(v) => onParam('atmoColor', v)} />
      </Section>
      <Section title={translate("Surface palette")}>
        <ColorRow param="colSand" label={translate("Sand")} value={p.colSand} onChange={(v) => onParam('colSand', v)} />
        <ColorRow param="colRock" label={translate("Rock")} value={p.colRock} onChange={(v) => onParam('colRock', v)} />
        <ColorRow param="colSnow" label={translate("Snow & ice")} value={p.colSnow} onChange={(v) => onParam('colSnow', v)} />
        <Slider param="bandSoftness" label={translate("Biome blend")} value={p.bandSoftness} min={0.005} max={0.2} step={0.005} digits={3} onChange={(v) => onParam('bandSoftness', v)} title={translate("Width of the transitions between biomes")} />
      </Section>
      <Section title={translate("Snow & poles")}>
        <Slider param="snowLine" label={translate("Snow line")} value={p.snowLine} min={0.1} max={1.2} step={0.02} onChange={(v) => onParam('snowLine', v)} title={translate("Altitude where snow starts at the equator (drops toward the poles)")} />
        <Slider param="polarCaps" label={translate("Polar ice")} value={p.polarCaps} min={0} max={1} step={0.05} onChange={(v) => onParam('polarCaps', v)} title={translate("Extent of the polar ice sheets and sea ice")} />
      </Section>
      <Section title={translate("Stylized shading")} defaultOpen={false}>
        <Toggle param="toonEnabled" label={translate("Toon bands")} value={p.toonEnabled} onChange={(v) => onParam('toonEnabled', v)} />
        <Slider param="toonBands" label={translate("Bands")} value={p.toonBands} min={2} max={8} step={1} digits={0} onChange={(v) => onParam('toonBands', v)} />
        <Slider param="toonSoftness" label={translate("Band softness")} value={p.toonSoftness} min={0} max={0.3} step={0.005} digits={3} onChange={(v) => onParam('toonSoftness', v)} />
      </Section>
    </>
  );
}

export function WaterPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Ocean")}>
        <Toggle param="waterEnabled" label={translate("Enabled")} value={p.waterEnabled} onChange={(v) => onParam('waterEnabled', v)} />
        <Slider param="waterClarity" label={translate("Clarity")} value={p.waterClarity} min={0.005} max={0.4} step={0.005} digits={3} onChange={(v) => onParam('waterClarity', v)} title={translate("How deep light reaches before the water takes the shallow tint (fraction of the terrain relief)")} />
        <ColorRow param="colDeep" label={translate("Deep water")} value={p.colDeep} onChange={(v) => onParam('colDeep', v)} />
        <ColorRow param="colShallow" label={translate("Shallow tint")} value={p.colShallow} onChange={(v) => onParam('colShallow', v)} />
        <Slider param="waterSpec" label={translate("Sun glint")} value={p.waterSpec} min={0} max={2} step={0.05} onChange={(v) => onParam('waterSpec', v)} />
        <Slider param="waterEmissive" label={translate("Molten")} value={p.waterEmissive} min={0} max={1} step={0.05} onChange={(v) => onParam('waterEmissive', v)} title={translate("Self-lit liquid (lava seas); foam becomes cooled crust")} />
      </Section>
      <Section title={translate("Rivers")}>
        <Slider param="riverWidth" label={translate("River width")} value={p.riverWidth} min={0} max={2} step={0.05} onChange={(v) => onParam('riverWidth', v)} title={translate("Rivers of a simulated terrain: 1 = to the simulation's scale, 0 = no rivers")} />
      </Section>
      <Section title={translate("Waves")}>
        <Slider param="waveSize" label={translate("Wave size")} value={p.waveSize} min={0.5} max={40} step={0.5} digits={1} onChange={(v) => onParam('waveSize', v)} title={translate("Longest wavelength in world units — detail below a pixel turns into glint roughness")} />
        <Slider param="waveHeight" label={translate("Wave height")} value={p.waveHeight} min={0} max={2} step={0.05} onChange={(v) => onParam('waveHeight', v)} title={translate("Steepness: calm mirror to rough sea")} />
        <Slider param="waveSpeed" label={translate("Wave speed")} value={p.waveSpeed} min={0} max={3} step={0.05} onChange={(v) => onParam('waveSpeed', v)} />
      </Section>
      <Section title={translate("Foam")}>
        <Slider param="foamWidth" label={translate("Shore width")} value={p.foamWidth} min={0} max={1} step={0.01} onChange={(v) => onParam('foamWidth', v)} title={translate("Width of the swash line, surf zone and wet sand along the coasts")} />
        <Slider param="foamAmount" label={translate("Amount")} value={p.foamAmount} min={0} max={2} step={0.05} onChange={(v) => onParam('foamAmount', v)} />
        <Slider param="whitecaps" label={translate("Whitecaps")} value={p.whitecaps} min={0} max={1} step={0.05} onChange={(v) => onParam('whitecaps', v)} title={translate("Breaking crests in windy open water")} />
        <ColorRow param="colFoam" label={translate("Foam")} value={p.colFoam} onChange={(v) => onParam('colFoam', v)} />
      </Section>
    </>
  );
}

export function CloudsPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Clouds")}>
        <Toggle param="cloudsEnabled" label={translate("Enabled")} value={p.cloudsEnabled} onChange={(v) => onParam('cloudsEnabled', v)} />
        <SelectRow param="cloudModel" label={translate("Model")} value={p.cloudModel} options={[
          { value: 'classic', label: 'Classic' },
          { value: 'v2', label: 'Clouds V2' },
        ]} onChange={(v) => onParam('cloudModel', v)} title={translate("Cloud renderer: Classic, or V2 billowy weather-map cumulus (realistic cells, domed tops, eroded edges)")} />
        <Slider param="cloudCoverage" label={translate("Coverage")} value={p.cloudCoverage} min={0} max={1} step={0.02} onChange={(v) => onParam('cloudCoverage', v)} />
        <Slider param="cloudDensity" label={translate("Density")} value={p.cloudDensity} min={0.1} max={2} step={0.05} onChange={(v) => onParam('cloudDensity', v)} title={translate("Optical thickness of the volume")} />
        <Slider param="cloudSoftness" label={translate("Softness")} value={p.cloudSoftness} min={0.01} max={0.5} step={0.01} onChange={(v) => onParam('cloudSoftness', v)} title={translate("How gradually systems thin out into broken fields")} />
        <Slider param="cloudShadowStrength" label={translate("Shadows")} value={p.cloudShadowStrength} min={0} max={1} step={0.05} onChange={(v) => onParam('cloudShadowStrength', v)} title={translate("Shadows cast on land and sea")} />
      </Section>
      <Section title={translate("Shape & motion")}>
        <Slider param="cloudScale" label={translate("System scale")} value={p.cloudScale} min={1} max={10} step={0.1} digits={1} onChange={(v) => onParam('cloudScale', v)} title={translate("Frequency of weather systems")} />
        <Slider param="cloudDetail" label={translate("Erosion")} value={p.cloudDetail} min={0} max={1} step={0.05} onChange={(v) => onParam('cloudDetail', v)} title={translate("Wispy bottoms / billowy tops")} />
        <Slider param="cloudDetailScale" label={translate("Billow size")} value={p.cloudDetailScale} min={0.3} max={3} step={0.05} onChange={(v) => onParam('cloudDetailScale', v)} />
        {p.cloudModel === 'v2' && <Slider param="cloudCellSize" label={translate("Cell size")} value={p.cloudCellSize} min={0.3} max={4} step={0.05} onChange={(v) => onParam('cloudCellSize', v)} title={translate("V2: size of the cumulus cells and formations")} />}
        <Slider param="cloudAltitude" label={translate("Altitude")} value={p.cloudAltitude} min={0} max={0.03} step={0.001} digits={3} onChange={(v) => onParam('cloudAltitude', v)} title={translate("Cloud base above sea level (fraction of radius)")} />
        <Slider param="cloudThickness" label={translate("Thickness")} value={p.cloudThickness} min={0.002} max={0.03} step={0.001} digits={3} onChange={(v) => onParam('cloudThickness', v)} title={translate("Depth of the cloud layer (fraction of radius)")} />
        <Slider param="cloudTowering" label={translate("Towering")} value={p.cloudTowering} min={0} max={1} step={0.05} onChange={(v) => onParam('cloudTowering', v)} title={translate("Vertical development: low flat decks to tall towering cumulonimbus")} />
        <Slider param="cloudShear" label={translate("Wind shear")} value={p.cloudShear} min={0} max={1} step={0.05} onChange={(v) => onParam('cloudShear', v)} title={translate("Upper winds carry cloud tops downstream: towers lean")} />
        <Slider param="cloudSpeed" label={translate("Speed")} value={p.cloudSpeed} min={0} max={3} step={0.05} onChange={(v) => onParam('cloudSpeed', v)} />
      </Section>
      <Section title={translate("Light")}>
        <Slider param="cloudSilverLining" label={translate("Silver lining")} value={p.cloudSilverLining} min={0} max={2} step={0.05} onChange={(v) => onParam('cloudSilverLining', v)} title={translate("Forward-scattering glow on cloud edges when looking toward the sun")} />
      </Section>
      <Section title={translate("Quality")}>
        <Slider param="cloudQuality" label={translate("Ray steps")} value={p.cloudQuality} min={24} max={128} step={4} digits={0} onChange={(v) => onParam('cloudQuality', v)} title={translate("Maximum raymarch steps through the cloud layer")} />
        <Slider param="cloudResolution" label={translate("Resolution")} value={p.cloudResolution} min={0.25} max={1} step={0.05} onChange={(v) => onParam('cloudResolution', v)} title={translate("Pixel budget of the cloud pass when the planet fills the screen — a smaller planet automatically gets full-resolution clouds")} />
      </Section>
      <Section title={translate("Colors")}>
        <ColorRow param="cloudColor" label={translate("Cloud")} value={p.cloudColor} onChange={(v) => onParam('cloudColor', v)} />
        <ColorRow param="cloudShadow" label={translate("Sky-lit tint")} value={p.cloudShadow} onChange={(v) => onParam('cloudShadow', v)} />
      </Section>
    </>
  );
}

const WEATHER_KINDS = [
  { type: 'storm', label: 'Thunderstorm', icon: CloudLightning },
  { type: 'hurricane', label: 'Hurricane', icon: Tornado },
  { type: 'rain', label: 'Rain front', icon: CloudRain },
  { type: 'clear', label: 'Clear sky', icon: Sun },
];
const kindOf = (type) => WEATHER_KINDS.find((k) => k.type === type) ?? WEATHER_KINDS[0];

// Tinted icon tile of a weather kind (or action tone)
function WxIcon({ icon: Icon, tone, size = 14 }) {
  return <span className={`wx-ico wx-${tone}`} aria-hidden><Icon size={size} strokeWidth={2} /></span>;
}

// Icon + label action button; `trailing` marks a secondary icon (pin: +)
function WxButton({ icon, tone, label, trailing: Trailing, ...rest }) {
  return (
    <button type="button" className={`wx-btn wx-${tone}`} {...rest}>
      <WxIcon icon={icon} tone={tone} />
      <span className="wx-btn-label">{label}</span>
      {Trailing && <Trailing className="wx-btn-trailing" size={13} strokeWidth={2.25} aria-hidden />}
    </button>
  );
}

// Polls the live weather state (its clock runs outside React).
function useWeatherState(weather, pick) {
  const [state, setState] = useState(() => (weather ? pick(weather) : null));
  useEffect(() => {
    if (!weather) return undefined;
    const tick = () => setState(pick(weather));
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [weather]);
  return state;
}

const liveSnapshot = (weather) => ({
  time: weather.time,
  systems: weather.list().map((s) => ({ id: s.id, source: s.source, type: s.type, strength: s.strength, lat: s.lat, lon: s.lon })),
});

function WeatherClock({ weather }) {
  useLocale();
  const live = useWeatherState(weather, liveSnapshot);
  if (!live) return null;
  const counts = WEATHER_KINDS.map((k) => [k, live.systems.filter((s) => s.type === k.type).length]).filter(([, n]) => n);
  return (
    <div className="wx-clock">
      <div className="wx-clock-row">
        <span className="ctl-label">{translate("Weather time")}</span>
        <span className="wx-clock-time">{translate("{0} s", { 0: Math.floor(live.time) })}</span>
        <button type="button" className="wx-link" onClick={() => { weather.time = 0; }} title={translate("Replay the timeline from 0 s (timed and repeating systems restart)")}>{translate("Restart")}</button>
      </div>
      <div className="wx-clock-active">
        {counts.length
          ? counts.map(([k, n]) => <span key={k.type} className={`wx-chip wx-${k.type}`}>{translate(k.label)} × {n}</span>)
          : <span className="wx-empty">{translate("No active systems")}</span>}
      </div>
    </div>
  );
}

function LiveEvents({ weather, viewLatLon }) {
  useLocale();
  const [duration, setDuration] = useState(60);
  const live = useWeatherState(weather, liveSnapshot);
  if (!weather) return null;
  const spawn = (type) => {
    const { lat, lon } = viewLatLon?.() ?? { lat: 0, lon: 0 };
    weather.add({ type, lat, lon, duration, fadeIn: Math.min(6, duration * 0.2), fadeOut: Math.min(10, duration * 0.3) });
  };
  const runtime = live?.systems.filter((s) => s.source === 'runtime') ?? [];
  return (
    <>
      <p className="shader-hint">{translate("Spawn a timed system under the center of the view: it builds up, lasts, then dissipates. Live events are not saved.")}</p>
      <Slider label={translate("Duration")} value={duration} min={10} max={300} step={5} digits={0} onChange={setDuration} title={translate("Seconds of weather time, fades included")} />
      <div className="wx-grid">
        {WEATHER_KINDS.map((k) => (
          <WxButton key={k.type} icon={k.icon} tone={k.type} label={translate(k.label)} onClick={() => spawn(k.type)} />
        ))}
        <WxButton icon={Zap} tone="strike" label={translate("Strike")} onClick={() => weather.strike({ ground: true })} title={translate("Fire a lightning strike in an active system")} />
        <WxButton icon={Wind} tone="fade" label={translate("Fade all out")} onClick={() => weather.clear({ fadeOut: 5 })} disabled={!runtime.length} />
      </div>
      {runtime.length > 0 && (
        <ul className="wx-live">
          {runtime.map((s) => (
            <li key={s.id}>
              <WxIcon icon={kindOf(s.type).icon} tone={s.type} size={12} />
              <span className="wx-live-name">{translate(kindOf(s.type).label)}</span>
              <span className="wx-live-meta">{Math.round(s.lat)}°, {Math.round(s.lon)}° · {Math.round(s.strength * 100)}%</span>
              <button type="button" className="wx-x" aria-label={translate("Dissipate")} title={translate("Dissipate")} onClick={() => weather.remove(s.id)}><X size={13} /></button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function PinnedSystem({ sys, index, onChange, onRemove }) {
  useLocale();
  const set = (key, value) => onChange(index, { ...sys, [key]: value });
  const flashes = sys.type === 'storm' || sys.type === 'hurricane';
  // switching type keeps the place and the timing, the rest takes the new type's defaults
  const retype = (type) => onChange(index, { type, lat: sys.lat, lon: sys.lon, heading: sys.heading, speed: sys.speed,
    start: sys.start, duration: sys.duration, period: sys.period, fadeIn: sys.fadeIn, fadeOut: sys.fadeOut });
  return (
    <div className="wx-card">
      <div className="wx-card-head">
        <WxIcon icon={kindOf(sys.type).icon} tone={sys.type} />
        <select value={sys.type} aria-label={translate("System type")} onChange={(e) => retype(e.target.value)}>
          {WEATHER_KINDS.map((k) => <option key={k.type} value={k.type}>{translate(k.label)}</option>)}
        </select>
        <button type="button" className="wx-x" aria-label={translate("Remove system")} title={translate("Remove system")} onClick={() => onRemove(index)}><X size={13} /></button>
      </div>
      <Slider label={translate("Latitude")} value={sys.lat} min={-85} max={85} step={0.5} digits={1} onChange={(v) => set('lat', v)} />
      <Slider label={translate("Longitude")} value={sys.lon} min={-180} max={180} step={0.5} digits={1} onChange={(v) => set('lon', v)} />
      <Slider label={translate("Radius")} value={sys.radius} min={2} max={40} step={0.5} digits={1} onChange={(v) => set('radius', v)} title={translate("Degrees of arc")} />
      <Slider label={translate("Intensity")} value={sys.intensity} min={0} max={1} step={0.05} onChange={(v) => set('intensity', v)} />
      {sys.type !== 'clear' && <Slider label={translate("Rain")} value={sys.rain} min={0} max={1} step={0.05} onChange={(v) => set('rain', v)} />}
      {flashes && <Slider label={translate("Lightning")} value={sys.lightning} min={0} max={2} step={0.05} onChange={(v) => set('lightning', v)} />}
      {sys.type === 'hurricane' && <Slider label={translate("Spin")} value={sys.spin} min={-0.5} max={0.5} step={0.01} onChange={(v) => set('spin', v)} title={translate("Radians per second; positive turns counter-clockwise seen from above")} />}
      <Slider label={translate("Heading")} value={sys.heading} min={0} max={360} step={5} digits={0} onChange={(v) => set('heading', v)} title={translate("Direction of travel: 0 north, 90 east")} />
      <Slider label={translate("Track speed")} value={sys.speed} min={0} max={0.2} step={0.005} digits={3} onChange={(v) => set('speed', v)} title={translate("Degrees of arc per weather second")} />
      <Slider label={translate("Lifetime")} value={sys.duration} min={0} max={600} step={5} digits={0} onChange={(v) => set('duration', v)} title={translate("Seconds alive, fades included (0 = permanent)")} />
      {sys.duration > 0 && <>
        <Slider label={translate("Starts at")} value={sys.start} min={0} max={600} step={5} digits={0} onChange={(v) => set('start', v)} title={translate("Weather time of the first appearance")} />
        <Slider label={translate("Repeat every")} value={sys.period} min={0} max={900} step={5} digits={0} onChange={(v) => set('period', v)} title={translate("Seconds between appearances (0 = once)")} />
        <Slider label={translate("Fade in")} value={sys.fadeIn} min={0} max={120} step={1} digits={0} onChange={(v) => set('fadeIn', v)} />
        <Slider label={translate("Fade out")} value={sys.fadeOut} min={0} max={120} step={1} digits={0} onChange={(v) => set('fadeOut', v)} />
      </>}
    </div>
  );
}

export function WeatherPanel({ params: p, onParam, weather, viewLatLon }) {
  useLocale();
  const systems = p.weatherSystems ?? [];
  const setSystems = (next) => onParam('weatherSystems', next);
  const pin = (type) => {
    const { lat, lon } = viewLatLon?.() ?? { lat: 0, lon: 0 };
    setSystems([...systems, normalizeWeatherSystem({ type, lat: Math.round(lat * 2) / 2, lon: Math.round(lon * 2) / 2, fadeIn: 8, fadeOut: 12 })]);
  };
  return (
    <>
      <Section title={translate("Weather")}>
        <Toggle param="weatherEnabled" label={translate("Enabled")} value={p.weatherEnabled} onChange={(v) => onParam('weatherEnabled', v)} />
        <Slider param="weatherSpeed" label={translate("Weather speed")} value={p.weatherSpeed} min={0} max={5} step={0.05} onChange={(v) => onParam('weatherSpeed', v)} title={translate("Clock of the weather systems: lifecycles, storm tracks, lightning")} />
        {!p.cloudsEnabled && <p className="shader-hint">{translate("Weather needs the cloud layer: enable it in the Clouds tab.")}</p>}
        <WeatherClock weather={weather} />
      </Section>
      <Section title={translate("Storm systems")}>
        <Slider param="stormCount" label={translate("Storms & fronts")} value={p.stormCount} min={0} max={6} step={1} digits={0} onChange={(v) => onParam('stormCount', v)} title={translate("Thunderstorm clusters and rain fronts alive at once: they form, travel and dissipate on their own")} />
        <Slider param="hurricaneCount" label={translate("Hurricanes")} value={p.hurricaneCount} min={0} max={3} step={1} digits={0} onChange={(v) => onParam('hurricaneCount', v)} title={translate("Tropical cyclones alive at once: eye, eyewall, spiral rain bands")} />
        <Slider param="stormSize" label={translate("System size")} value={p.stormSize} min={0.3} max={2.5} step={0.05} onChange={(v) => onParam('stormSize', v)} />
        <Slider param="stormLifetime" label={translate("Lifetime")} value={p.stormLifetime} min={20} max={600} step={5} digits={0} onChange={(v) => onParam('stormLifetime', v)} title={translate("Mean lifetime of a system in weather seconds (it builds up and dissipates)")} />
      </Section>
      <Section title={translate("Rain")}>
        <Slider param="rainAmount" label={translate("Rain")} value={p.rainAmount} min={0} max={1} step={0.05} onChange={(v) => onParam('rainAmount', v)} title={translate("Precipitation from dense convective clouds: rain shafts, darker storm clouds, wet ground")} />
        <ColorRow param="rainColor" label={translate("Rain tint")} value={p.rainColor} onChange={(v) => onParam('rainColor', v)} />
      </Section>
      <Section title={translate("Lightning")}>
        <Slider param="lightningAmount" label={translate("Frequency")} value={p.lightningAmount} min={0} max={1} step={0.05} onChange={(v) => onParam('lightningAmount', v)} title={translate("Strike rate in thunderstorms and hurricane eyewalls")} />
        <Slider param="lightningBrightness" label={translate("Brightness")} value={p.lightningBrightness} min={0} max={3} step={0.05} onChange={(v) => onParam('lightningBrightness', v)} />
        <ColorRow param="lightningColor" label={translate("Flash color")} value={p.lightningColor} onChange={(v) => onParam('lightningColor', v)} />
      </Section>
      <Section title={translate("Live events")}>
        <LiveEvents weather={weather} viewLatLon={viewLatLon} />
      </Section>
      <Section title={translate("Pinned systems")}>
        <p className="shader-hint">{translate("Systems saved with the planet. Lifetime 0 keeps one forever; otherwise it follows the weather timeline, optionally repeating.")}</p>
        <div className="wx-grid">
          {WEATHER_KINDS.map((k) => (
            <WxButton key={k.type} icon={k.icon} tone={k.type} label={translate(k.label)} trailing={Plus} onClick={() => pin(k.type)} title={translate("Pin at the center of the view")} />
          ))}
        </div>
        {systems.map((sys, i) => (
          <PinnedSystem key={i} sys={sys} index={i}
            onChange={(index, next) => setSystems(systems.map((s, j) => (j === index ? normalizeWeatherSystem(next) ?? s : s)))}
            onRemove={(index) => setSystems(systems.filter((_, j) => j !== index))} />
        ))}
      </Section>
    </>
  );
}

export function GasFlowPanel({ params: p, onParam, onGasPreset }) {
  useLocale();
  return (
    <>
      <Section title={translate("Preset")}>
        <div className="preset-grid">
          {Object.entries(GAS_PRESETS).map(([key, def]) => (
            <button key={key} type="button" className="preset-btn" onClick={() => onGasPreset(key)}>
              {translate(def.label)}
            </button>
          ))}
        </div>
      </Section>
      <Section title={translate("Bands")}>
        <Slider param="gasBandCount" label={translate("Band count")} value={p.gasBandCount} min={2} max={32} step={1} digits={0} onChange={(v) => onParam('gasBandCount', v)} title={translate("Belts + zones from pole to pole")} />
        <Slider param="gasContrast" label={translate("Contrast")} value={p.gasContrast} min={0} max={1} step={0.05} onChange={(v) => onParam('gasContrast', v)} title={translate("Brightness difference between dark belts and bright zones")} />
        <Slider param="gasBandWarp" label={translate("Waviness")} value={p.gasBandWarp} min={0} max={1.5} step={0.05} onChange={(v) => onParam('gasBandWarp', v)} title={translate("How much the band edges meander")} />
        <Slider param="gasPolarHaze" label={translate("Polar haze")} value={p.gasPolarHaze} min={0} max={1} step={0.05} onChange={(v) => onParam('gasPolarHaze', v)} title={translate("Banding dissolves into cyclones under a haze toward the poles")} />
      </Section>
      <Section title={translate("Flow")}>
        <Slider param="gasWarp" label={translate("Turbulence")} value={p.gasWarp} min={0} max={1.5} step={0.05} onChange={(v) => onParam('gasWarp', v)} title={translate("Eddies in the shear zones between belts and zones")} />
        <Slider param="gasScale" label={translate("Eddy scale")} value={p.gasScale} min={0.8} max={8} step={0.1} digits={1} onChange={(v) => onParam('gasScale', v)} title={translate("Frequency of the turbulent eddies")} />
        <Slider param="gasFlowSpeed" label={translate("Flow speed")} value={p.gasFlowSpeed} min={0} max={3} step={0.05} onChange={(v) => onParam('gasFlowSpeed', v)} title={translate("Zonal jet + churn speed")} />
      </Section>
      <Section title={translate("Body")}>
        <Slider param="gasTilt" label={translate("Axial tilt")} value={p.gasTilt} min={0} max={90} step={0.5} digits={1} onChange={(v) => onParam('gasTilt', v)} title={translate("Tilt of the spin axis (and the ring plane), degrees")} />
        <Slider param="gasLimb" label={translate("Limb darkening")} value={p.gasLimb} min={0} max={1} step={0.05} onChange={(v) => onParam('gasLimb', v)} title={translate("Minnaert limb darkening of the hazy cloud tops")} />
      </Section>
    </>
  );
}

export function GasStormsPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Storms")}>
        <Toggle param="gasStormsEnabled" label={translate("Enabled")} value={p.gasStormsEnabled} onChange={(v) => onParam('gasStormsEnabled', v)} />
        <Slider param="gasGreatSpot" label={translate("Great spot")} value={p.gasGreatSpot} min={0} max={1} step={0.05} onChange={(v) => onParam('gasGreatSpot', v)} title={translate("Size of the giant anticyclone (0 = none)")} />
        <Slider param="gasStorms" label={translate("Oval count")} value={p.gasStorms} min={0} max={1} step={0.05} onChange={(v) => onParam('gasStorms', v)} title={translate("Number of smaller vortices (white ovals, dark barges)")} />
        <Slider param="gasStormScale" label={translate("Oval size")} value={p.gasStormScale} min={0.3} max={3} step={0.05} onChange={(v) => onParam('gasStormScale', v)} />
      </Section>
    </>
  );
}

export function GasColorsPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Cloud colors")}>
        <ColorRow param="gasColorZone" label={translate("Zones")} value={p.gasColorZone} onChange={(v) => onParam('gasColorZone', v)} />
        <ColorRow param="gasColorBelt" label={translate("Belts")} value={p.gasColorBelt} onChange={(v) => onParam('gasColorBelt', v)} />
        <ColorRow param="gasColorAccent" label={translate("Accent")} value={p.gasColorAccent} onChange={(v) => onParam('gasColorAccent', v)} />
        <ColorRow param="gasColorStorm" label={translate("Great spot")} value={p.gasColorStorm} onChange={(v) => onParam('gasColorStorm', v)} />
        <ColorRow param="gasColorPolar" label={translate("Polar haze")} value={p.gasColorPolar} onChange={(v) => onParam('gasColorPolar', v)} />
      </Section>
      <Section title={translate("Atmosphere")}>
        <ColorRow param="gasAtmoColor" label={translate("Scattering tint")} value={p.gasAtmoColor} onChange={(v) => onParam('gasAtmoColor', v)} />
        <Slider param="gasAtmoStrength" label={translate("Density")} value={p.gasAtmoStrength} min={0} max={2} step={0.05} onChange={(v) => onParam('gasAtmoStrength', v)} title={translate("Air above the cloud tops: limb glow and blue haze")} />
        <Slider param="gasAtmoHaze" label={translate("Haze")} value={p.gasAtmoHaze} min={0} max={1} step={0.05} onChange={(v) => onParam('gasAtmoHaze', v)} title={translate("Aerosol haze (Mie scattering)")} />
      </Section>
    </>
  );
}

export function GasRingsPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Rings")}>
        <Toggle param="gasRingsEnabled" label={translate("Enabled")} value={p.gasRingsEnabled} onChange={(v) => onParam('gasRingsEnabled', v)} />
        <Slider param="gasRingInner" label={translate("Inner radius")} value={p.gasRingInner} min={1.05} max={3} step={0.01} onChange={(v) => onParam('gasRingInner', Math.min(v, p.gasRingOuter - 0.05))} title={translate("Inner edge, in planet radii")} />
        <Slider param="gasRingOuter" label={translate("Outer radius")} value={p.gasRingOuter} min={1.2} max={4} step={0.01} onChange={(v) => onParam('gasRingOuter', Math.max(v, p.gasRingInner + 0.05))} title={translate("Outer edge, in planet radii")} />
        <Slider param="gasRingOpacity" label={translate("Opacity")} value={p.gasRingOpacity} min={0} max={2} step={0.02} onChange={(v) => onParam('gasRingOpacity', v)} title={translate("Optical depth of the ring particles")} />
        <ColorRow param="gasRingColor" label={translate("Color")} value={p.gasRingColor} onChange={(v) => onParam('gasRingColor', v)} />
      </Section>
    </>
  );
}

export function GasLightingPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Lighting")}>
        <Slider param="sunAzimuth" label={translate("Sun azimuth")} value={p.sunAzimuth} min={0} max={360} step={1} digits={0} onChange={(v) => onParam('sunAzimuth', v)} />
        <Slider param="sunElevation" label={translate("Sun elevation")} value={p.sunElevation} min={-30} max={90} step={1} digits={0} onChange={(v) => onParam('sunElevation', v)} />
        <Slider param="sunIntensity" label={translate("Sun intensity")} value={p.sunIntensity} min={0.2} max={2.5} step={0.05} onChange={(v) => onParam('sunIntensity', v)} />
        <Slider param="ambient" label={translate("Ambient")} value={p.ambient} min={0} max={0.8} step={0.02} onChange={(v) => onParam('ambient', v)} />
        <Slider param="exposure" label={translate("Exposure")} value={p.exposure} min={0.2} max={3} step={0.05} onChange={(v) => onParam('exposure', v)} />
        <Toggle param="toonEnabled" label={translate("Toon shading")} value={p.toonEnabled} onChange={(v) => onParam('toonEnabled', v)} />
        <Slider param="toonBands" label={translate("Toon bands")} value={p.toonBands} min={2} max={8} step={1} digits={0} onChange={(v) => onParam('toonBands', v)} />
      </Section>
    </>
  );
}

export function StarSurfacePanel({ params: p, onParam, onStarPreset }) {
  useLocale();
  return (
    <>
      <Section title={translate("Preset")}>
        <div className="preset-grid">
          {Object.entries(STAR_PRESETS).map(([key, def]) => (
            <button key={key} type="button" className="preset-btn" onClick={() => onStarPreset(key)}>
              {translate(def.label)}
            </button>
          ))}
        </div>
      </Section>
      <Section title={translate("Photosphere")}>
        <Slider param="starTemperature" label={translate("Temperature")} value={p.starTemperature} min={2000} max={30000} step={100} digits={0} onChange={(v) => onParam('starTemperature', v)} title={translate("Effective temperature in kelvin — sets the blackbody colour")} />
        <Slider param="starBrightness" label={translate("Brightness")} value={p.starBrightness} min={0.2} max={5} step={0.05} onChange={(v) => onParam('starBrightness', v)} title={translate("Emitted radiance: higher overexposes the disc into glare")} />
        <Slider param="starLimbDarken" label={translate("Limb darkening")} value={p.starLimbDarken} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starLimbDarken', v)} title={translate("1 = solar; the limb also reddens")} />
      </Section>
      <Section title={translate("Convection")}>
        <Slider param="starNoiseScale" label={translate("Granule scale")} value={p.starNoiseScale} min={0.5} max={8} step={0.1} digits={1} onChange={(v) => onParam('starNoiseScale', v)} title={translate("Size of the convection cells (larger = smaller cells)")} />
        <Slider param="starGranules" label={translate("Granulation")} value={p.starGranules} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starGranules', v)} title={translate("Contrast between bright cells and dark lanes")} />
        <Slider param="starTurbulence" label={translate("Network")} value={p.starTurbulence} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starTurbulence', v)} title={translate("Supergranulation network and large-scale mottling")} />
        <Slider param="starFaculae" label={translate("Faculae")} value={p.starFaculae} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starFaculae', v)} title={translate("Bright magnetic network, strongest toward the limb")} />
        <Slider param="starFlowSpeed" label={translate("Flow speed")} value={p.starFlowSpeed} min={0} max={3} step={0.05} onChange={(v) => onParam('starFlowSpeed', v)} title={translate("Convection + rotation speed")} />
      </Section>
    </>
  );
}

export function StarColorsPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Colors")}>
        <ColorRow param="starTint" label={translate("Tint")} value={p.starTint} onChange={(v) => onParam('starTint', v)} />
        <ColorRow param="starChromoColor" label={translate("Chromosphere")} value={p.starChromoColor} onChange={(v) => onParam('starChromoColor', v)} />
        <ColorRow param="starCoronaColor" label={translate("Corona")} value={p.starCoronaColor} onChange={(v) => onParam('starCoronaColor', v)} />
      </Section>
    </>
  );
}

export function StarSunspotsPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Sunspots")}>
        <Toggle param="starSpotsEnabled" label={translate("Enabled")} value={p.starSpotsEnabled} onChange={(v) => onParam('starSpotsEnabled', v)} />
        <Slider param="starSpots" label={translate("Amount")} value={p.starSpots} min={0} max={1} step={0.05} onChange={(v) => onParam('starSpots', v)} title={translate("Magnetic activity: spot coverage in the active belts")} />
        <Slider param="starSpotScale" label={translate("Region size")} value={p.starSpotScale} min={0.5} max={8} step={0.1} digits={1} onChange={(v) => onParam('starSpotScale', v)} title={translate("Frequency of the active regions (larger = smaller groups)")} />
      </Section>
    </>
  );
}

export function StarCoronaPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Corona")}>
        <Toggle param="starCoronaEnabled" label={translate("Enabled")} value={p.starCoronaEnabled} onChange={(v) => onParam('starCoronaEnabled', v)} />
        <Slider param="starCoronaSize" label={translate("Size")} value={p.starCoronaSize} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starCoronaSize', v)} title={translate("Extent of the outer corona")} />
        <Slider param="starCoronaStrength" label={translate("Strength")} value={p.starCoronaStrength} min={0} max={2} step={0.05} onChange={(v) => onParam('starCoronaStrength', v)} />
        <Slider param="starFlares" label={translate("Streamers")} value={p.starFlares} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starFlares', v)} title={translate("Contrast of the radial streamers")} />
      </Section>
      <Section title={translate("Limb")}>
        <Slider param="starProminences" label={translate("Prominences")} value={p.starProminences} min={0} max={1.5} step={0.05} onChange={(v) => onParam('starProminences', v)} title={translate("Glowing plasma loops rising off the limb")} />
      </Section>
      <Section title={translate("Glare")}>
        <Slider param="starBloom" label={translate("Bloom")} value={p.starBloom} min={0} max={3} step={0.05} onChange={(v) => onParam('starBloom', v)} title={translate("Glare spreading from the overexposed disc")} />
        <Slider param="exposure" label={translate("Exposure")} value={p.exposure} min={0.2} max={3} step={0.05} onChange={(v) => onParam('exposure', v)} />
      </Section>
    </>
  );
}

export function StarMotionPanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Motion")}>
        <Slider param="starPulseAmount" label={translate("Pulse amount")} value={p.starPulseAmount} min={0} max={0.08} step={0.002} digits={3} onChange={(v) => onParam('starPulseAmount', v)} title={translate("Radius breathing of a pulsating variable (0 = quiet star)")} />
        <Slider param="starPulseSpeed" label={translate("Pulse speed")} value={p.starPulseSpeed} min={0} max={4} step={0.1} digits={1} onChange={(v) => onParam('starPulseSpeed', v)} />
      </Section>
    </>
  );
}

export function ShaderPanel({ starShader, onStarShaderChange, onStarShaderApply, starShaderStatus }) {
  useLocale();
  return (
    <>
      <Section title={translate("Custom star shader")}>
        <p className="shader-hint">{translate("The full")}<code>starSurface()</code>{translate("function of the sun — edit it and hit Apply. Compile errors show up below without touching the running shader. All")}<code>uStar*</code>{translate("uniforms stay bound to the Star panel sliders.")}</p>
        <textarea
          className="shader-editor"
          spellCheck={false}
          value={starShader}
          onChange={(e) => onStarShaderChange(e.target.value)}
        />
        <div className="export-actions">
          <button type="button" className="action-btn primary" onClick={() => onStarShaderApply(starShader)}>{translate("Apply")}</button>
          <button
            type="button"
            className="action-btn"
            onClick={() => {
              onStarShaderChange(DEFAULT_STAR_BODY);
              onStarShaderApply(DEFAULT_STAR_BODY);
            }}
          >{translate("Reset to default")}</button>
        </div>
        {starShaderStatus && (
          <div className={`shader-status ${starShaderStatus.ok ? 'ok' : 'err'}`}>
            {starShaderStatus.ok ? translate('Compiled — shader applied.') : starShaderStatus.error}
          </div>
        )}
      </Section>
    </>
  );
}

export function PerformancePanel({ params: p, onParam }) {
  useLocale();
  return (
    <>
      <Section title={translate("Rendering")}>
        <SelectRow param="renderResolution" label={translate("Resolution")} value={p.renderResolution} options={[
          { value: '1', label: translate('100% (Native)') },
          { value: '0.85', label: '85%' },
          { value: '0.75', label: '75%' },
          { value: '0.67', label: '67%' },
          { value: '0.5', label: '50%' },
          { value: '0.33', label: '33%' },
          { value: '0.25', label: '25%' },
        ]} onChange={(v) => onParam('renderResolution', Number(v))} title={translate("Render at a percentage of the display resolution. 50% uses one quarter of the pixels.")} />
        <SelectRow param="upscaler" label={translate("Upscaler")} value={p.upscaler} options={[
          { value: 'bilinear', label: translate('Bilinear') },
          { value: 'spatial', label: translate('Spatial') },
        ]} onChange={(v) => onParam('upscaler', v)} title={translate("Reconstruct reduced-resolution frames: Bilinear is faster; Spatial uses sharper bicubic reconstruction. Active below 100%.")} />
      </Section>
      {p.mode === 'planet' && (
        <>
          <Section title="LOD">
            <Slider param="maxDepth" label={translate("Max depth")} value={p.maxDepth} min={2} max={11} step={1} digits={0} onChange={(v) => onParam('maxDepth', v)} title={translate("Quadtree subdivision limit (rebuild)")} />
            <Slider param="splitFactor" label={translate("Split factor")} value={p.splitFactor} min={1.2} max={4} step={0.1} digits={1} onChange={(v) => onParam('splitFactor', v)} title={translate("Higher = subdivide sooner (more detail, more chunks)")} />
            <Slider param="chunkRes" label={translate("Chunk res")} value={p.chunkRes} min={8} max={64} step={8} digits={0} onChange={(v) => onParam('chunkRes', v)} title={translate("Grid quads per chunk side (rebuild)")} />
          </Section>
          <Section title={translate("Debug")}>
            <Toggle param="wireframe" label={translate("Wireframe")} value={p.wireframe} onChange={(v) => onParam('wireframe', v)} />
          </Section>
        </>
      )}
    </>
  );
}

const FORMAT_OPTIONS = [
  { value: 'glb', label: 'GLB / GLTF' },
  { value: 'obj', label: 'OBJ + textures' },
];

const RES_OPTIONS = [
  { value: '64', label: '64 x 64' },
  { value: '128', label: '128 x 128 (Recommended)' },
  { value: '256', label: '256 x 256' },
  { value: '512', label: '512 x 512' },
];

const TEX_OPTIONS = [
  { value: '512', label: '512 x 512' },
  { value: '1024', label: '1024 x 1024' },
  { value: '2048', label: '2048 x 2048 (Crisp)' },
  { value: '4096', label: '4096 x 4096 (UHD)' },
];

export function ExportPanel({ params: p, terrain, paint, onExport, onScreenshot }) {
  useLocale();
  const isStar = p.mode === 'star';
  const isGas = p.mode === 'gas';
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [opt, setOpt] = useState({
    format: 'glb',
    includeMesh: true,
    meshRes: '128',
    bakeColor: true,
    bakeLighting: false,
    texRes: '1024',
    exportWater: false,
    exportPreset: true,
  });
  const set = (key, value) => setOpt((prev) => ({ ...prev, [key]: value }));

  const doExport = async () => {
    setBusy(true);
    setStatus(translate('Preparing export...'));
    try {
      await onExport(opt, setStatus);
      setStatus(translate('Export complete'));
    } catch (err) {
      console.error(err);
      setStatus(translate('Export failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Section title={translate("Quick export")}>
        <div className="export-actions">
          <button type="button" className="action-btn primary" onClick={doExport} disabled={busy}>
            {busy ? translate('Exporting...') : isStar ? translate('Export Star') : isGas ? translate('Export Gas Planet') : translate('Export Planet')}
          </button>
          <button type="button" className="action-btn" onClick={onScreenshot} disabled={busy}>{translate("Screenshot")}</button>
        </div>
        {status && <div className="export-status">{translateExternalMessage(status)}</div>}
      </Section>

      <Section title={translate("Format & resolution")}>
        <SelectRow param="format" label={translate("Format")} value={opt.format} options={FORMAT_OPTIONS} onChange={(v) => set('format', v)} />
        <Toggle param="includeMesh" label={isStar ? translate('Include Star Mesh') : isGas ? translate('Include Gas Planet Mesh') : translate('Include Planet Mesh')} value={opt.includeMesh} onChange={(v) => set('includeMesh', v)} />
        {opt.includeMesh && (
          <SelectRow param="meshRes" label={translate("Mesh Resolution")} value={opt.meshRes} options={RES_OPTIONS} onChange={(v) => set('meshRes', v)} />
        )}
      </Section>

      <Section title={translate("Texture baking")}>
        <Toggle param="bakeColor" label={translate("Bake Color Texture")} value={opt.bakeColor} onChange={(v) => set('bakeColor', v)} />
        {opt.bakeColor && (
          <>
            {!isStar && (
              <Toggle param="bakeLighting" label={translate("Bake Lighting into Color")} value={opt.bakeLighting} onChange={(v) => set('bakeLighting', v)} />
            )}
            <SelectRow param="texRes" label={translate("Texture Size")} value={opt.texRes} options={TEX_OPTIONS} onChange={(v) => set('texRes', v)} />
          </>
        )}
      </Section>

      <Section title={translate("Additional assets")} defaultOpen={false}>
        {!isStar && !isGas && (
          <Toggle param="exportWater" label={translate("Include Water Shell")} value={opt.exportWater} onChange={(v) => set('exportWater', v)} />
        )}
        <Toggle param="exportPreset" label={translate("Export Preset (JSON)")} value={opt.exportPreset} onChange={(v) => set('exportPreset', v)} />
      </Section>

      <UseInCodeSection params={p} terrain={terrain} paint={paint} />
    </>
  );
}

// The current body as a procedural-planets constructor call, for pasting
// into another three.js project.
function UseInCodeSection({ params, terrain, paint }) {
  useLocale();
  const [copied, setCopied] = useState('');
  const code = planetCodeSnippet(params, terrain, paint);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(translate('Copied to clipboard'));
    } catch {
      setCopied(translate('Select the code and copy it manually'));
    }
    window.setTimeout(() => setCopied(''), 2000);
  };
  return (
    <Section title={translate("Use in code")} defaultOpen={false}>
      <div className="export-actions">
        <button type="button" className="action-btn" onClick={copy}>{translate("Copy code")}</button>
      </div>
      {copied && <div className="export-status">{copied}</div>}
      <pre className="code-snippet">{code}</pre>
    </Section>
  );
}

export const PANELS = [
  { id: 'terrain', label: 'Terrain', component: TerrainPanel, modes: ['planet'] },
  { id: 'biomes', label: 'Biomes', component: BiomesPanel, modes: ['planet'] },
  { id: 'style', label: 'Style', component: StylePanel, modes: ['planet'] },
  { id: 'water', label: 'Water', component: WaterPanel, modes: ['planet'] },
  { id: 'clouds', label: 'Clouds', component: CloudsPanel, modes: ['planet'] },
  { id: 'weather', label: 'Weather', component: WeatherPanel, modes: ['planet'] },
  { id: 'gasFlow', label: 'Flow', component: GasFlowPanel, modes: ['gas'] },
  { id: 'gasStorms', label: 'Storms', component: GasStormsPanel, modes: ['gas'] },
  { id: 'gasColors', label: 'Colors', component: GasColorsPanel, modes: ['gas'] },
  { id: 'gasRings', label: 'Rings', component: GasRingsPanel, modes: ['gas'] },
  { id: 'gasLighting', label: 'Lighting', component: GasLightingPanel, modes: ['gas'] },
  { id: 'starSurface', label: 'Surface', component: StarSurfacePanel, modes: ['star'] },
  { id: 'starColors', label: 'Colors', component: StarColorsPanel, modes: ['star'] },
  { id: 'starSunspots', label: 'Sunspots', component: StarSunspotsPanel, modes: ['star'] },
  { id: 'starCorona', label: 'Corona', component: StarCoronaPanel, modes: ['star'] },
  { id: 'starMotion', label: 'Motion', component: StarMotionPanel, modes: ['star'] },
  // Shader tab hidden for now — ShaderPanel + Engine.setStarShader stay wired,
  // re-add { id: 'shader', modes: ['star'] } here to bring it back.
  { id: 'perf', label: 'Perf', component: PerformancePanel, modes: ['planet', 'gas', 'star'] },
  { id: 'export', label: 'Export', component: ExportPanel, modes: ['planet', 'gas', 'star'] },
];
