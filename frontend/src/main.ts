import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

bootstrapApplication(App, appConfig)
  .catch((err) => console.error(err));

// Compteur FPS opt-in (`?fps=1`) : chargé à la demande, donc aucun coût (ni code
// exécuté, ni chunk téléchargé) quand le paramètre est absent.
if (new URLSearchParams(location.search).get('fps') === '1') {
  import('./app/core/fps-meter').then(m => m.startFpsMeter());
}
