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
const camera = require('./camera');
const printer = require('./printer');

// ──────────────────────────────────────────────────────────────────────────────
// Configuration partagée. (Le backend Express a été supprimé le 2026-09-06 ;
// ces emplacements restent ceux d'origine pour conserver photos et réglages.)
//   PHOTOS_DIR  : Application/  (metadata.json + <uuid>.jpg)
//   SETTINGS    : PhotoBooth/settings.json (stickers, déco off., PIN…)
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

// ── Réglages : valeurs par défaut ────────────────────────────────────────────
const SETTINGS_DEFAULTS = {
  theme: 'studio',
  accentOverride: '#d4a574',
  buttonSize: 1,
  adminPin: '1234',
  officialDeco: null,
  customStickers: [],
  lensRotation: { normal: 180, wide: 0 },
};

function readSettings() {
  try {
    return { ...SETTINGS_DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) };
  } catch {
    return { ...SETTINGS_DEFAULTS };
  }
}
function writeSettings(data) {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2));
}

// ── Photos / métadonnées ─────────────────────────────────────────────────────
function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE, 'utf-8'));
  } catch {
    return [];
  }
}
function writeMeta(meta) {
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}
function dataUrlToBuffer(dataUrl) {
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

// ──────────────────────────────────────────────────────────────────────────────
// Handlers IPC — toute la logique « backend » de la borne (photos, réglages,
// impression). Consommés par le renderer via le preload (StorageService).
// ──────────────────────────────────────────────────────────────────────────────
ipcMain.handle('photos:list', () => readMeta());

ipcMain.handle('photos:save', (_e, { dataUrl, dataUrlRaw }) => {
  if (!dataUrl) throw new Error('dataUrl required');
  const id = crypto.randomUUID();
  const filename = `${id}.jpg`;
  fs.writeFileSync(path.join(PHOTOS_DIR, filename), dataUrlToBuffer(dataUrl));

  let filenameRaw;
  if (dataUrlRaw) {
    filenameRaw = `${id}_raw.jpg`;
    fs.writeFileSync(path.join(PHOTOS_DIR, filenameRaw), dataUrlToBuffer(dataUrlRaw));
  }
  const photo = { id, filename, filenameRaw, createdAt: new Date().toISOString(), printed: false };
  const meta = readMeta();
  meta.push(photo);
  writeMeta(meta);
  return photo;
});

ipcMain.handle('photos:delete', (_e, id) => {
  const meta = readMeta();
  const idx = meta.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  const [photo] = meta.splice(idx, 1);
  [photo.filename, photo.filenameRaw].filter(Boolean).forEach((f) => {
    const fp = path.join(PHOTOS_DIR, f);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  });
  writeMeta(meta);
  return true;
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
ipcMain.handle('print', async (_e, { photoId, variant = 'deco' }) => {
  const meta = readMeta();
  const photo = meta.find((p) => p.id === photoId);
  if (!photo) throw new Error('Photo introuvable');
  const filename = variant === 'raw' && photo.filenameRaw ? photo.filenameRaw : photo.filename;
  const filePath = path.join(PHOTOS_DIR, filename);
  if (!fs.existsSync(filePath)) throw new Error('Fichier photo manquant');

  const res = await printer.submit(filePath, { photoId, variant });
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

// État de la file + dépannage (exposés dans l'admin, derrière le PIN).
ipcMain.handle('printer:status', () => printer.status());
ipcMain.handle('printer:cancelAll', () => printer.cancelAll());
ipcMain.handle('printer:reset', () => printer.reset());

// ── Caméra : pilotage direct de libcamera (voir camera.js) ───────────────────
// Remplace getUserMedia + libcamerify, qui ne donnait accès qu'à UN capteur.
ipcMain.handle('camera:lenses', () => camera.availableLenses());
ipcMain.handle('camera:start', (_e, lens) => {
  const info = camera.start(lens);
  return { ...info, url: camera.streamUrl(lens) };
});
ipcMain.handle('camera:stop', () => { camera.stop(); return true; });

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

function serveFile(absPath, fallback) {
  let p = absPath;
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    if (!fallback) return new Response('Not found', { status: 404 });
    p = fallback;
  }
  return net.fetch('file://' + p);
}

app.whenReady().then(async () => {
  // Caméras : découverte des capteurs (par nom, pas par libellé V4L2) puis
  // ouverture du tuyau MJPEG local, avant de charger le renderer.
  await camera.listCameras();
  await camera.startServer();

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
  win.loadURL('app://local/index.html');

  // Quitter la borne avec Échap (utile en test ; à retirer si non souhaité).
  win.webContents.on('before-input-event', (e, input) => {
    if (input.key === 'Escape') {
      e.preventDefault();
      app.quit();
    }
  });
});

app.on('window-all-closed', () => app.quit());
// Ne jamais laisser un rpicam-vid orphelin derrière soi (caméra verrouillée).
app.on('before-quit', () => {
  camera.stop();
  printer.stop();
});
