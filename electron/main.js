// PhotoBooth — processus principal Electron.
//
// Objectif : faire tourner la borne comme une application de bureau autonome,
// SANS serveur Node/Express séparé ni API HTTP. Toute la logique « backend »
// (photos, impression, réglages) est servie ici via IPC (ipcMain.handle), et le
// rendu Angular est chargé depuis le build via un protocole applicatif `app://`.
//
// Voir JOURNAL.md (entrée Electron) et SPECIFICATION.md §12.

const { app, BrowserWindow, dialog, ipcMain, protocol, net, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const camera = require('./camera');
const printer = require('./printer');
const usb = require('./usb');
const library = require('./library');

// ──────────────────────────────────────────────────────────────────────────────
// Configuration partagée. (Le backend Express a été supprimé le 2026-09-06 ;
// ces emplacements restent ceux d'origine pour conserver photos et réglages.)
//   photos      : ~/Desktop/Photos PhotoBooth ou clé USB (electron/library.js)
//   SETTINGS    : PhotoBooth/settings.json (déco off., réglages…)
// Surchargeable par variables d'environnement.
// ──────────────────────────────────────────────────────────────────────────────
const APP_ROOT = path.resolve(__dirname, '..'); // .../PhotoBooth
const SETTINGS_FILE =
  process.env.SETTINGS_FILE || path.join(APP_ROOT, 'settings.json');
// Imprimante et cadrage du tirage : voir electron/printer.js.
const DIST_DIR = path.join(APP_ROOT, 'frontend', 'dist', 'frontend', 'browser');

// ── Stockage JSON fiable (repris du backend de la branche CANON) ─────────────
//  - écriture ATOMIQUE : `<fichier>.tmp` puis rename (une coupure de courant en
//    pleine écriture ne peut plus tronquer metadata.json / settings.json) ;
//  - lecture SÛRE : un fichier illisible n'est pas remplacé en silence par une
//    valeur vide (que la prochaine écriture rendrait définitive) : on garde
//    d'abord une copie `.corrupt-<horodatage>`.
function readJson(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback; // premier lancement
    console.error(`[store] lecture impossible de ${file} :`, e);
    throw e; // vraie erreur d'E/S : ne jamais masquer (évite d'écraser de bonnes données)
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    const backup = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.copyFileSync(file, backup);
      console.error(`[store] ${file} corrompu (${e.message}) — copie conservée : ${backup}`);
    } catch (ce) {
      console.error(`[store] ${file} corrompu ET copie impossible :`, ce);
    }
    return fallback;
  }
}
function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function writeJsonAtomic(file, data) {
  writeFileAtomic(file, JSON.stringify(data, null, 2));
}

// ── Réglages : valeurs par défaut ────────────────────────────────────────────
const SETTINGS_DEFAULTS = {
  theme: 'studio',
  officialDeco: null,
  customStickers: [],
  // Zoom de recadrage appliqué à l'aperçu ET à la photo (1 à 1,5) et partie
  // conservée (0 haut, 0,5 centre, 1 bas). Ex. 1,2 + bas : masque le bandeau
  // « Pas de carte » que le R10 incruste en haut de sa sortie HDMI.
  // Aperçu en direct : plein écran (« cover ») ou carte exacte (spéc §1.1).
  previewFullScreen: true,
  // Photos : 'pc' (Bureau), 'usb' (clé) ou 'both' (spéc §7).
  photoDest: 'pc',
  // Volumes en % (Réglages → Son, spéc §4bis) ; 0 = coupé.
  volumeCountdown: 50,
  volumeShutter: 50,
};

function readSettings() {
  return { ...SETTINGS_DEFAULTS, ...readJson(SETTINGS_FILE, {}) };
}
function writeSettings(data) {
  writeJsonAtomic(SETTINGS_FILE, data);
}

// ── Photos (spéc §7) : dossier du Bureau, un sous-dossier par « journée » de
// MIDI à MIDI. Rangement, lecture et clé USB : electron/library.js.
function exportRoot() {
  // Sur le Bureau (demande 2026-12-10), nom distinct de l'icône « PhotoBooth ».
  return process.env.PHOTOS_EXPORT_DIR || path.join(app.getPath('desktop'), 'Photos PhotoBooth');
}
// ── Dossier des décos (spéc §6, 2026-12-23) ──────────────────────────────────
// Sur le Bureau : on y dépose les images, « + Ajouter une image » s'y ouvre.
function decosDir() {
  const dir = process.env.DECOS_DIR || path.join(app.getPath('desktop'), 'Décos PhotoBooth');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const DECO_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
};

// Destination (réglage `photoDest`) : PC, clé USB ou les deux.
const photoDest = () => {
  const d = readSettings().photoDest;
  return ['pc', 'usb', 'both'].includes(d) ? d : 'pc';
};
library.init({ root: exportRoot(), dest: photoDest });

// ── Clé débranchée → retour au PC (spéc §7, demande 2026-12-23) ──────────────
// Le RÉGLAGE repasse à 'pc' ; rebrancher la clé ne la re-sélectionne pas. Deux
// absences de suite (~4 s) : une brève coupure USB ne change rien. Les photos
// prises entre-temps vont déjà sur le PC (library.js).
const KEY_WATCH_MS = 2000;
let keyMisses = 0;
async function watchKey() {
  try {
    if (photoDest() === 'pc' || await usb.present()) keyMisses = 0;
    else if (++keyMisses >= 2) {
      keyMisses = 0;
      writeSettings({ ...readSettings(), photoDest: 'pc' });
      console.log('[usb] clé absente : retour au stockage sur le PC');
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('storage:keyLost');
    }
  } catch (e) {
    console.error('[usb] surveillance :', e.message); // état inconnu : on ne change rien
  }
  setTimeout(watchKey, KEY_WATCH_MS);
}

// Ménage au démarrage (spéc §7) : restes de photos supprimées à la main.
async function tidyUp() {
  for (const store of ['pc', 'usb']) {
    try {
      if (store === 'usb' && !await usb.key()) continue;
      const n = await usb.track(() => library.tidy(store));
      if (n.thumbs || n.lines) console.log(`[photos] ménage (${store}) : ${n.thumbs} miniature(s), ${n.lines} ligne(s) retirée(s)`);
    } catch (e) {
      console.error(`[photos] ménage (${store}) abandonné :`, e.message);
    }
  }
}

// ── État du stockage (onglet « Stockage ») ───────────────────────────────────
async function space(dir, bytesPerPhoto) {
  const s = await fs.promises.statfs(dir);
  const free = s.bavail * s.bsize;
  return {
    free, total: s.blocks * s.bsize,
    photosLeft: bytesPerPhoto ? Math.floor(free / bytesPerPhoto) : null,
  };
}
async function storageStatus() {
  const dest = photoDest();
  const avg = await library.averageBytes().catch(() => null);
  await fs.promises.mkdir(exportRoot(), { recursive: true });
  const pc = await space(exportRoot(), avg);
  let key = null;
  try {
    const k = await usb.key();
    if (k) key = { id: k.id, label: k.label, model: k.model, size: k.size, error: k.error || null, ...(k.error ? {} : await space(k.mount, avg)) };
  } catch (e) {
    console.error('[usb] détection :', e.message);
  }
  return { dest, pc, key, missed: library.missed.count, error: library.missed.error };
}

// ──────────────────────────────────────────────────────────────────────────────
// Handlers IPC — toute la logique « backend » de la borne (photos, réglages,
// impression). Consommés par le renderer via le preload (StorageService).
// ──────────────────────────────────────────────────────────────────────────────
ipcMain.handle('photos:list', () => library.list());
// JPEG en BINAIRE (Uint8Array via l'IPC, sans base64).
ipcMain.handle('photos:save', (_e, parts) => library.save(parts || {}));
ipcMain.handle('photos:delete', (_e, id) => library.remove(id));
// Miniatures manquantes : le renderer lit le JPEG plein, le réduit hors du fil
// principal puis renvoie les miniatures (sinon la grille saccade).
ipcMain.handle('photos:read', (_e, filename) => library.read(filename));
ipcMain.handle('photos:setThumbs', (_e, id, parts) => library.setThumbs(id, parts));

ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:put', (_e, patch) => {
  const updated = { ...readSettings(), ...patch };
  writeSettings(updated);
  return updated;
});

ipcMain.handle('storage:status', () => storageStatus());
ipcMain.handle('storage:days', () => library.days());
ipcMain.handle('storage:copyDays', (_e, days) => library.copyDays(days));
ipcMain.handle('storage:deleteDays', (_e, days) => library.deleteDays(days));
ipcMain.handle('storage:progress', () => ({ ...library.progress }));
ipcMain.handle('storage:eject', () => usb.eject());
ipcMain.handle('storage:format', (_e, id) => usb.format(String(id)));

// Images du dossier des décos, choisies DANS la borne (vignettes tactiles).
const decoMime = (name) => DECO_MIME[path.extname(name).slice(1).toLowerCase()];
ipcMain.handle('deco:list', async () => (await fs.promises.readdir(decosDir(), { withFileTypes: true }))
  .filter((f) => !f.isDirectory() && !f.name.startsWith('.') && decoMime(f.name))
  .map((f) => f.name).sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })));
ipcMain.handle('deco:read', async (_e, name) => {
  if (typeof name !== 'string' || path.basename(name) !== name || !decoMime(name)) throw new Error('image inconnue');
  return { mime: decoMime(name), bytes: await fs.promises.readFile(path.join(decosDir(), name)) };
});

// « Autre dossier… » : boîte du système (un appui long au doigt la fait passer
// derrière la borne, signalé le 2026-12-23 : ne plus en faire le chemin normal).
// Choix d'une image de déco → data URL, ou null si annulé. Boîte native et non
// <input type="file"> : lui ne permet pas de choisir le dossier d'ouverture.
ipcMain.handle('deco:pick', async (e) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
    title: 'Choisir une décoration',
    defaultPath: decosDir(),
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: Object.keys(DECO_MIME).flatMap((x) => [x, x.toUpperCase()]) }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  const mime = DECO_MIME[path.extname(file).slice(1).toLowerCase()];
  if (!mime) throw new Error('format non pris en charge');
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
});

// ──────────────────────────────────────────────────────────────────────────────
// Impression — 1 copie fixe, version décorée (défaut) ou brute.
//
// La mécanique (vérification, déduplication, suivi jusqu'à la sortie réelle)
// vit dans electron/printer.js ; voir l'en-tête de ce fichier et
// IMPRESSION-FILE-ATTENTE.md pour l'incident du 2026-09-09 qui l'a motivée.
//
// IMPORTANT : ce handler résout dès que CUPS a ACCEPTÉ le travail, pas quand la
// photo est sortie. `printed` n'est donc plus écrit ici — c'est `onSettled`,
// plus bas, qui le fait quand le travail a réellement quitté la file.
// ──────────────────────────────────────────────────────────────────────────────
// `page` (facultatif) : page d'impression recentrée composée par le renderer
// (spéc §1.1 — photo simple posée sur la zone visible de la carte). Écrite
// dans un fichier temporaire, supprimé dès que CUPS l'a reçue (`lp` copie le
// fichier dans sa file avant de rendre la main). Absente → fichier tel quel.
ipcMain.handle('print', async (_e, { photoId, variant = 'deco', page } = {}) => {
  const photo = await library.get(photoId);
  if (!photo) throw new Error('Photo introuvable');
  const filename = variant === 'raw' && photo.filenameRaw ? photo.filenameRaw : photo.filename;
  let filePath = library.resolve(filename);
  if (!filePath || !fs.existsSync(filePath)) throw new Error('Fichier photo manquant');

  let tmp = null;
  if (page && page.length) {
    tmp = path.join(os.tmpdir(), `photobooth-print-${path.basename(photoId)}-${variant}.jpg`);
    fs.writeFileSync(tmp, Buffer.from(page));
    filePath = tmp;
  }
  let res;
  try {
    res = await printer.submit(filePath, { photoId, variant });
  } finally {
    if (tmp) fs.rm(tmp, { force: true }, () => {});
  }
  if (!res.duplicate) {
    // Le tirage est parti : un état non noté ne doit pas passer pour un échec.
    await library.setInfo(photoId, { printJobId: res.jobId, printStatus: 'queued' })
      .catch((e) => console.error('[photos] état du tirage non noté :', e.message));
  }
  return res;
});

// Marquage à la sortie RÉELLE du tirage (ou à son échec/annulation).
printer.onSettled = ({ photoId, state, jobId }) => {
  library.setInfo(photoId, {
    printStatus: state, printJobId: jobId,
    ...(state === 'done' ? { printed: true, printedAt: new Date().toISOString() } : {}),
  }).catch((e) => console.error('[photos] état du tirage non noté :', e.message));
};

// État de la file + dépannage (exposés dans l'admin).
ipcMain.handle('printer:status', () => printer.status());
ipcMain.handle('printer:cancelAll', () => printer.cancelAll());
ipcMain.handle('printer:reset', () => printer.reset());

// ── Appareil photo Canon EOS R10 (voir camera.js et spéc §13) ────────────────
// Aperçu par le boîtier HDMI (ffmpeg), live view USB en secours ; photo par USB.
ipcMain.handle('camera:status', () => camera.status());
ipcMain.handle('camera:start', (_e, source) => camera.startLive(source));
ipcMain.handle('camera:stop', () => camera.stopLive());
ipcMain.handle('camera:capture', () => camera.capture());

// ──────────────────────────────────────────────────────────────────────────────
// Protocoles : `app://` sert le build Angular, `pbphoto://` sert les fichiers
// photo du Bureau ou de la clé (library.js).
// ──────────────────────────────────────────────────────────────────────────────
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'pbphoto', privileges: { standard: true, secure: true, stream: true } },
]);

// Accélération GPU : on autorise le GPU (ignore-gpu-blocklist) sans forcer les
// chemins zero-copy/dma-buf que le pilote du Pi ne sait pas exporter (sinon
// spam d'erreurs gbm et latence accrue). À ajuster sur le matériel si besoin.
app.commandLine.appendSwitch('ignore-gpu-blocklist');

// Une seule instance de la borne (CLAUDE.md) : lancée au démarrage de session
// ET par l'icône du bureau, une 2e instance garderait le boîtier HDMI et l'USB
// de l'appareil. La 2e se ferme aussitôt, la 1re repasse au premier plan.
if (!app.requestSingleInstanceLock()) {
  console.log('[app] borne déjà ouverte : cette instance se ferme.');
  app.exit(0);
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
}

function serveFile(absPath, fallback) {
  let p = absPath;
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    if (!fallback) return new Response('Not found', { status: 404 });
    p = fallback;
  }
  return net.fetch('file://' + p);
}

app.whenReady().then(async () => {
  try { decosDir(); } catch (e) { console.error('[app] dossier des décos :', e.message); }
  // Appareil photo : détection (gphoto2 --auto-detect) puis ouverture du tuyau
  // MJPEG local de l'aperçu (HDMI ou USB de secours), avant de charger le renderer.
  await camera.startServer();
  await camera.detect();

  // Autoriser l'accès caméra/micro sans boîte de dialogue (borne dédiée).
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(true));
  session.defaultSession.setPermissionCheckHandler(() => true);

  // app://local/<path>  →  fichier dans le build Angular ; fallback index.html.
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname);
    const target = path.join(DIST_DIR, rel === '/' ? 'index.html' : rel);
    return serveFile(target, path.join(DIST_DIR, 'index.html'));
  });

  // pbphoto://local/<pc|usb>/<journée>/…  →  fichier photo (library.resolve)
  protocol.handle('pbphoto', (req) => {
    const url = new URL(req.url);
    const file = library.resolve(decodeURIComponent(url.pathname).slice(1));
    return file ? serveFile(file) : new Response('Not found', { status: 404 });
  });

  const win = new BrowserWindow({
    fullscreen: true,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  // Messages « [camera] » du renderer (aperçu HDMI, bascule USB…) recopiés
  // dans la sortie de la borne : sinon invisibles hors DevTools.
  win.webContents.on('console-message', (e, _level, message) => {
    const msg = (e && e.message) || message;
    if (typeof msg === 'string' && msg.startsWith('[camera]')) console.log(`${msg} (renderer)`);
  });
  // `PB_FPS=1 ./electron/run.sh` : compteur FPS en haut à gauche (fps-meter.ts).
  win.loadURL('app://local/index.html' + (process.env.PB_FPS ? '?fps=1' : ''));

  // Laisse à la clé le temps d'être reconnue au démarrage du Pi.
  setTimeout(watchKey, 15000);
  setTimeout(tidyUp, 20000);

  // Quitter la borne avec Échap (utile en test ; à retirer si non souhaité).
  win.webContents.on('before-input-event', (e, input) => {
    if (input.key === 'Escape') {
      e.preventDefault();
      app.quit();
    }
  });
});

app.on('window-all-closed', () => app.quit());
// Ne jamais laisser un gphoto2 orphelin derrière soi (appareil verrouillé).
let quitting = false;
app.on('before-quit', (e) => {
  // Laisser finir la photo en cours d'écriture sur la clé (15 s au plus).
  if (usb.busy() && !quitting) {
    e.preventDefault();
    quitting = true;
    Promise.race([usb.idle(), new Promise((r) => setTimeout(r, 15000))]).then(() => app.quit());
    return;
  }
  camera.shutdown();
  printer.stop();
});
