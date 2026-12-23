// PhotoBooth — processus principal Electron.
//
// Objectif : faire tourner la borne comme une application de bureau autonome,
// SANS serveur Node/Express séparé ni API HTTP. Toute la logique « backend »
// (photos, impression, réglages) est servie ici via IPC (ipcMain.handle), et le
// rendu Angular est chargé depuis le build via un protocole applicatif `app://`.
//
// Voir JOURNAL.md (entrée Electron) et SPECIFICATION.md §12.

const { app, BrowserWindow, ipcMain, protocol, net, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const camera = require('./camera');
const printer = require('./printer');

// ──────────────────────────────────────────────────────────────────────────────
// Configuration partagée. (Le backend Express a été supprimé le 2026-09-06 ;
// ces emplacements restent ceux d'origine pour conserver photos et réglages.)
//   PHOTOS_DIR  : Application/  (metadata.json + <uuid>.jpg)
//   SETTINGS    : PhotoBooth/settings.json (déco off., réglages…)
// Surchargeable par variables d'environnement.
// ──────────────────────────────────────────────────────────────────────────────
const APP_ROOT = path.resolve(__dirname, '..'); // .../PhotoBooth
const PHOTOS_DIR =
  process.env.PHOTOS_DIR || path.resolve(APP_ROOT, '..'); // .../Application
const META_FILE = path.join(PHOTOS_DIR, 'metadata.json');
const SETTINGS_FILE =
  process.env.SETTINGS_FILE || path.join(APP_ROOT, 'settings.json');
// Imprimante et cadrage du tirage : voir electron/printer.js.
const DIST_DIR = path.join(APP_ROOT, 'frontend', 'dist', 'frontend', 'browser');

if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR, { recursive: true });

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
};

function readSettings() {
  return { ...SETTINGS_DEFAULTS, ...readJson(SETTINGS_FILE, {}) };
}
function writeSettings(data) {
  writeJsonAtomic(SETTINGS_FILE, data);
}

// ── Export par journée (spéc §7, 2026-12-10) ─────────────────────────────────
// Copie d'archive de chaque photo gardée, rangée par « journée » de MIDI à
// MIDI (heure locale) pour regrouper la soirée et le lendemain matin :
//   ~/Images/PhotoBooth/2026-12-13/avec-deco/2026-12-13_23h41m07.jpg
//   ~/Images/PhotoBooth/2026-12-13/sans-deco/2026-12-13_23h41m07.jpg
// Indépendante de la galerie (metadata.json) ; un échec ne fait pas échouer
// la sauvegarde.
function exportRoot() {
  // Sur le Bureau (demande 2026-12-10), nom distinct de l'icône « PhotoBooth ».
  return process.env.PHOTOS_EXPORT_DIR || path.join(app.getPath('desktop'), 'Photos PhotoBooth');
}
const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
// Photomaton (`extras` = les 4 photos d'origine) : le montage va dans
// avec-deco/, les 4 originaux dans sans-deco/ en <nom>-1.jpg … <nom>-4.jpg.
function exportPhoto(date, { deco, raw, extras }) {
  try {
    const day = ymd(new Date(date.getTime() - 12 * 3600 * 1000)); // midi → midi
    const stamp = `${ymd(date)}_${pad2(date.getHours())}h${pad2(date.getMinutes())}m${pad2(date.getSeconds())}`;
    const dayDir = path.join(exportRoot(), day);
    const has = (b) => b && b.length;
    const plan = (base) => [
      ['avec-deco', `${base}.jpg`, deco],
      ...(extras && extras.length
        ? extras.map((b, i) => ['sans-deco', `${base}-${i + 1}.jpg`, b])
        : [['sans-deco', `${base}.jpg`, raw]]),
    ].filter(([, , buf]) => has(buf));
    // Même nom de base partout ; suffixe _2, _3… si la seconde est déjà prise.
    let targets = plan(stamp);
    for (let i = 2; targets.some(([sub, name]) => fs.existsSync(path.join(dayDir, sub, name))); i++) {
      targets = plan(`${stamp}_${i}`);
    }
    for (const [sub, name, buf] of targets) {
      fs.mkdirSync(path.join(dayDir, sub), { recursive: true });
      writeFileAtomic(path.join(dayDir, sub, name), Buffer.from(buf));
    }
  } catch (e) {
    console.error('[export] copie dans le dossier photos échouée :', e);
  }
}

// ── Photos / métadonnées ─────────────────────────────────────────────────────
function readMeta() {
  const v = readJson(META_FILE, []);
  return Array.isArray(v) ? v : [];
}
function writeMeta(meta) {
  writeJsonAtomic(META_FILE, meta);
}

// ──────────────────────────────────────────────────────────────────────────────
// Handlers IPC — toute la logique « backend » de la borne (photos, réglages,
// impression). Consommés par le renderer via le preload (StorageService).
// ──────────────────────────────────────────────────────────────────────────────
ipcMain.handle('photos:list', () => readMeta());

// Reçoit les JPEG en BINAIRE (Uint8Array via l'IPC, sans base64) : version
// décorée (obligatoire), brute et miniature. En cas d'échec d'écriture, les
// fichiers déjà écrits sont retirés : pas de photo « fantôme ».
ipcMain.handle('photos:save', (_e, { deco, raw, thumb, thumbRaw, extras, page } = {}) => {
  if (!deco || !deco.length) throw new Error('deco required');
  const id = crypto.randomUUID();
  const filename = `${id}.jpg`;
  const filenameRaw = raw && raw.length ? `${id}_raw.jpg` : undefined;
  const filenameThumb = thumb && thumb.length ? `${id}_thumb.jpg` : undefined;
  const filenameThumbRaw = thumbRaw && thumbRaw.length ? `${id}_thumbraw.jpg` : undefined;
  const written = [];
  try {
    writeFileAtomic(path.join(PHOTOS_DIR, filename), Buffer.from(deco));
    written.push(filename);
    if (filenameRaw) {
      writeFileAtomic(path.join(PHOTOS_DIR, filenameRaw), Buffer.from(raw));
      written.push(filenameRaw);
    }
    if (filenameThumb) {
      writeFileAtomic(path.join(PHOTOS_DIR, filenameThumb), Buffer.from(thumb));
      written.push(filenameThumb);
    }
    if (filenameThumbRaw) {
      writeFileAtomic(path.join(PHOTOS_DIR, filenameThumbRaw), Buffer.from(thumbRaw));
      written.push(filenameThumbRaw);
    }
    const now = new Date();
    const photo = {
      id, filename, filenameRaw, filenameThumb, filenameThumbRaw,
      createdAt: now.toISOString(), printed: false,
      // Photomaton : le fichier est déjà une page d'impression (spéc §1.1).
      ...(page ? { page: true } : {}),
    };
    const meta = readMeta();
    meta.push(photo);
    writeMeta(meta);
    exportPhoto(now, { deco, raw, extras });
    return photo;
  } catch (e) {
    written.forEach((f) => { try { fs.unlinkSync(path.join(PHOTOS_DIR, f)); } catch { /* absent */ } });
    console.error('[photos] sauvegarde échouée :', e);
    throw e;
  }
});

ipcMain.handle('photos:delete', (_e, id) => {
  const meta = readMeta();
  const idx = meta.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  const [photo] = meta.splice(idx, 1);
  [photo.filename, photo.filenameRaw, photo.filenameThumb, photo.filenameThumbRaw].filter(Boolean).forEach((f) => {
    const fp = path.join(PHOTOS_DIR, f);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  });
  writeMeta(meta);
  return true;
});

// Miniatures manquantes (photos antérieures aux miniatures) : le renderer lit
// le JPEG plein, le réduit hors du fil principal puis renvoie les miniatures.
// Sans elles, la grille décodait des JPEG de plusieurs Mo → saccades.
ipcMain.handle('photos:read', (_e, filename) => {
  return fs.readFileSync(path.join(PHOTOS_DIR, path.basename(String(filename))));
});

ipcMain.handle('photos:setThumbs', (_e, id, { thumb, thumbRaw } = {}) => {
  const meta = readMeta();
  const photo = meta.find((p) => p.id === id);
  if (!photo) return null;
  if (thumb && thumb.length && !photo.filenameThumb) {
    photo.filenameThumb = `${id}_thumb.jpg`;
    writeFileAtomic(path.join(PHOTOS_DIR, photo.filenameThumb), Buffer.from(thumb));
  }
  if (thumbRaw && thumbRaw.length && !photo.filenameThumbRaw) {
    photo.filenameThumbRaw = `${id}_thumbraw.jpg`;
    writeFileAtomic(path.join(PHOTOS_DIR, photo.filenameThumbRaw), Buffer.from(thumbRaw));
  }
  writeMeta(meta);
  return photo;
});

ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:put', (_e, patch) => {
  const updated = { ...readSettings(), ...patch };
  writeSettings(updated);
  return updated;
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
  const meta = readMeta();
  const photo = meta.find((p) => p.id === photoId);
  if (!photo) throw new Error('Photo introuvable');
  const filename = variant === 'raw' && photo.filenameRaw ? photo.filenameRaw : photo.filename;
  let filePath = path.join(PHOTOS_DIR, filename);
  if (!fs.existsSync(filePath)) throw new Error('Fichier photo manquant');

  let tmp = null;
  if (page && page.length) {
    tmp = path.join(os.tmpdir(), `photobooth-print-${photoId}-${variant}.jpg`);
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
    photo.printJobId = res.jobId;
    photo.printStatus = 'queued';
    writeMeta(meta);
  }
  return res;
});

// Marquage à la sortie RÉELLE du tirage (ou à son échec/annulation).
printer.onSettled = ({ photoId, state, jobId }) => {
  const meta = readMeta();
  const photo = meta.find((p) => p.id === photoId);
  if (!photo) return;
  photo.printStatus = state;
  photo.printJobId = jobId;
  if (state === 'done') {
    photo.printed = true;
    photo.printedAt = new Date().toISOString();
  }
  writeMeta(meta);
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
// photo depuis PHOTOS_DIR (remplace l'ancien GET /api/photos/file/...).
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

  // pbphoto://local/<filename>  →  PHOTOS_DIR/<filename>
  protocol.handle('pbphoto', (req) => {
    const url = new URL(req.url);
    const name = path.basename(decodeURIComponent(url.pathname));
    return serveFile(path.join(PHOTOS_DIR, name));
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
app.on('before-quit', () => {
  camera.shutdown();
  printer.stop();
});
