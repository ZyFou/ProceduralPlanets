import { translate } from '../i18n/locale.js';
import { useLocale } from '../i18n/useLocale.js';
import { ArrowLeft, Download, Gauge, HardDrive, Puzzle, Trees } from 'lucide-react';
import { chooseAddon, fetchAddon, useAddon } from './addonPrefs.js';

// The Addons page (#/addons): optional engine features, each switched on or
// off for this browser. See engine/addons.js.

const ADDON_INFO = [
  {
    name: 'trees',
    icon: Trees,
    title: 'Trees',
    description: 'Forests on terrestrial planets: full trees near the camera, impostors farther out, sun shadows on the ground and on each other.',
    size: '~20 KB',
    when: 'Downloads the first time you approach a planet with trees.',
  },
];

const STATUS_LABELS = {
  idle: 'Not downloaded yet',
  loading: 'Downloading…',
  ready: 'Ready',
  error: 'Download failed',
};

function AddonCard({ info }) {
  const { status, enabled } = useAddon(info.name);
  const Icon = info.icon;
  const state = !enabled ? 'off' : status;
  return (
    <section className={`addon-card is-${state}`} aria-labelledby={`addon-${info.name}`}>
      <span className="addon-card-icon"><Icon size={20} aria-hidden /></span>
      <div className="addon-card-main">
        <div className="addon-card-head">
          <h2 id={`addon-${info.name}`}>{translate(info.title)}</h2>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={translate(enabled ? 'Disable {0}' : 'Enable {0}', { 0: translate(info.title) })}
            className={`switch${enabled ? ' on' : ''}`}
            onClick={() => chooseAddon(info.name, !enabled)}
          >
            <span className="knob" />
          </button>
        </div>
        <p>{translate(info.description)}</p>
        <div className="addon-card-meta">
          <span className="addon-chip"><HardDrive size={12} aria-hidden /> {info.size}</span>
          <span className={`addon-chip addon-status is-${state}`}>
            <span className="addon-dot" aria-hidden />
            {enabled ? translate(STATUS_LABELS[status]) : translate('Disabled')}
          </span>
        </div>
        <p className="addon-card-note">
          {enabled ? translate(info.when) : translate('Never downloaded. Planets show no trees, but keep their settings.')}
          {enabled && (status === 'idle' || status === 'error') && (
            <> <button type="button" onClick={() => fetchAddon(info.name)}>
              <Download size={12} aria-hidden /> {translate(status === 'error' ? 'Try again' : 'Download now')}
            </button></>
          )}
        </p>
      </div>
    </section>
  );
}

export default function AddonsPage({ onBack }) {
  useLocale();
  return (
    <article className="confidentiality-page addons-page" aria-labelledby="addons-title">
      <button type="button" className="admin-back" onClick={onBack}><ArrowLeft size={14} /> {translate("Back to Procedural Planets")}</button>
      <header className="confidentiality-hero">
        <span className="confidentiality-icon"><Puzzle size={22} aria-hidden /></span>
        <div>
          <span>{translate("Studio")}</span>
          <h1 id="addons-title">{translate("Addons")}</h1>
          <p>{translate("Optional features that are not part of the first download. Switch on what you use.")}</p>
        </div>
      </header>

      <section className="confidentiality-summary" aria-label={translate("How addons work")}>
        <div><Gauge size={17} /><strong>{translate("Lighter start")}</strong><span>{translate("Addons are left out of the initial load of the studio.")}</span></div>
        <div><Download size={17} /><strong>{translate("On demand")}</strong><span>{translate("An enabled addon downloads the first time a planet needs it, then stays in your browser cache.")}</span></div>
        <div><HardDrive size={17} /><strong>{translate("Saved on this device")}</strong><span>{translate("Your choices are kept in this browser. Planet settings are never changed.")}</span></div>
      </section>

      <div className="addons-list">
        {ADDON_INFO.map((info) => <AddonCard key={info.name} info={info} />)}
      </div>
    </article>
  );
}
