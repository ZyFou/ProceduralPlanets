import { translate } from './i18n/locale.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import Root from './Root.jsx';
import { applyAddonPrefs } from './addons/addonPrefs.js';
import { AuthProvider } from './auth/AuthContext.jsx';
import { PopupProvider } from './components/ui/PopupProvider.jsx';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './cursors.css';
import './styles.css';

// the user's addon choices (Addons page), before any planet exists
applyAddonPrefs();

// modules are in: the loading screen moves on to the engine (App.jsx)
window.__ppLoader?.progress(0.1, translate('Starting engine'), 0.14);
performance.mark('pp:modules-loaded');
createRoot(document.getElementById('root')).render(
  <PopupProvider>
    <AuthProvider>
      <Root />
    </AuthProvider>
  </PopupProvider>,
);
