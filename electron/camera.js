// PhotoBooth — pilotage des caméras CSI depuis le processus principal.
//
// POURQUOI CE MODULE EXISTE (2026-09-06)
// ──────────────────────────────────────
// Jusqu'ici l'aperçu passait par getUserMedia + `libcamerify` (couche de compat
// V4L2 de libcamera). Diagnostic : cette couche n'expose qu'UNE SEULE caméra.
// Chromium énumérait 22 « caméras » aux libellés tous identiques et tronqués à
// 31 caractères (`/base/axi/pcie@1000120000/rp1/i`) : ce sont des alias du même
// flux. Mesure à l'appui — l'écart entre deux nœuds (MAE 1,06) est INFÉRIEUR au
// bruit d'un même capteur entre deux prises (MAE 2,12) : c'est bien la même
// source. Conséquence : quel que soit l'objectif choisi, la borne affichait
// toujours l'imx708 (le grand angle), et la 64MP n'était jamais utilisée.
//
// Aucun réglage frontend ne pouvait corriger ça. On pilote donc libcamera
// directement via `rpicam-vid`, seul moyen de choisir le capteur (`--camera N`).
// Le flux MJPEG est servi sur 127.0.0.1 et affiché par une simple <img> : le
// décodage est fait par Chromium, sans copie ni JavaScript par image.
//
// INVARIANT CAMÉRA (SPECIFICATION.md §3) — inchangé et même renforcé :
// flux UNIQUE, résolution FIXE, capture depuis le flux live. Il n'y a plus de
// couche V4L2 intermédiaire, donc plus d'`applyConstraints` possible.

const http = require('http');
const path = require('path');
const { spawn, execFile } = require('child_process');

// Résolution FIGÉE pour les deux objectifs. Passée de 1280×960 (4:3) à
// 1920×1080 (16:9) le 2026-09-06 : l'aperçu remplit désormais l'écran 16:9 de la
// borne sans bandes noires. Mesuré sur le matériel avant de basculer (deux
// rpicam-jpeg par capteur, comparaison de repères fixes) : à 1920×1080 la
// HAUTEUR du champ est identique au 4:3 et la LARGEUR augmente (×1,34 sur
// l'arducam, bien plus sur l'imx708 qui est 16:9 natif). On ne perd donc rien en
// haut ni en bas — on ajoute sur les côtés.
// La photo est un recadrage 3:2 centré de ce flux (1620×1080 utiles), soit le
// format exact du tirage 10×15 : ~274 dpi réels contre 215 avant.
// Ne pas rendre ce format variable : un changement de résolution en cours de
// flux est précisément ce qui figeait le pipeline libcamera.
const STREAM_WIDTH = 1920;
const STREAM_HEIGHT = 1080;
// Cadence FIXE. `--framerate` est indispensable : sans lui rpicam-vid retombe
// sur 30 fps (défaut `-1`).
//
// 30 et non 60 depuis le 2026-09-08. À 60, le panneau de diagnostic montrait
// 55 images/s produites pour seulement 30 affichées : Chromium plafonne à
// ~30 décodages/s sur ces images de 127 ko (22,4 ms chacune). Les 24 images/s
// excédentaires étaient encodées, transférées, puis jetées — du CPU et 6,8 Mo/s
// dépensés pour rien, au détriment du décodage lui-même.
// Le 60 fps datait du 1280×960 (images ~25 ko), où le décodage suivait.
const STREAM_FPS = Number(process.env.STREAM_FPS ?? 30);
// Qualité de l'encodage MJPEG (défaut rpicam-vid : 50, trop bas — voir ci-dessous).
const STREAM_QUALITY = Number(process.env.STREAM_QUALITY ?? 90);
// Débruitage : `cdn_hq` préserve le détail mais coûte du CPU ; `cdn_fast` et
// `auto` sont plus légers. Surchargeable pour comparer sans rebâtir.
const DENOISE = process.env.DENOISE || 'cdn_hq';

// ── Mise au point ───────────────────────────────────────────────────────────
// Fenêtre d'autofocus, en fractions du cadre : `x,y,largeur,hauteur`. Sans
// fenêtre, l'AF mesure sur TOUTE l'image et se cale volontiers sur le premier
// plan (constaté le 2026-09-06 : mise au point sur ce qui traîne en bas de
// cadre, visages jamais nets). On restreint donc la mesure au centre, décalé
// vers le haut, là où se trouvent les visages d'une personne debout ou assise.
// Fenêtre d'autofocus : `x,y,largeur,hauteur` en fractions du cadre. L'AF ne
// mesure QUE là-dedans. Vide = plein cadre.
//
// Par défaut depuis le 2026-09-08 : un carré centré (35-65 % en largeur,
// 30-70 % en hauteur), pour comparer avec le plein cadre. Le rectangle bleu de
// l'aperçu affiche cette zone, donc ce qu'on règle ici est ce qu'on voit.
// Mesure antérieure, à garder en tête : avec le PDAF encore actif, fenêtrer
// n'apportait rien (moteur 387 avec, 386 sans). La comparaison n'a pas été
// refaite depuis la correction du PDAF.
//
// Revenir au plein cadre : `AF_WINDOW= ./run.sh`.
const AF_WINDOW = process.env.AF_WINDOW ?? '0.35,0.30,0.30,0.40';
// Mise au point FIXE, valeur calibrée sur le matériel le 2026-09-06.
//
// ATTENTION : sur l'Arducam 64MP l'échelle « dioptries » de `--lens-position`
// est FAUSSE. Le pilote applique une conversion linéaire sur la course du
// moteur (mesuré : focus_absolute = lens-position × 68,2, de 0 à 1023) sans la
// calibration réelle de l'objectif. « 6,5 » ne veut donc pas dire 15 cm : c'est
// simplement la position moteur (443) où cet objectif est net à distance de
// pièce. Ne pas convertir cette valeur en distance, elle n'en est pas une.
//
// Balayage complet puis resserré, netteté mesurée (variance du laplacien) :
//   lens-position 0 (∞) → 2,6    5,75 →  7,6    6,25 → 23,7
//   lens-position 6     → 11,7    6,5 → 25,0    7    → 10,0
// L'autofocus continu, lui, se stabilisait à 386-387 (≈ 5,7), juste avant la
// montée : la profondeur de champ étant très étroite ici, ce quasi-succès
// coûtait 3,7× de netteté. C'était la cause des photos floues.
//
// La calibration est PROPRE À UN OBJECTIF : les deux capteurs ont chacun leur
// moteur (dw9807 distinct, cf. `v4l-subdev3` pour l'arducam et `v4l-subdev7`
// pour l'imx708) et leur course. 6,4 ne vaut que pour l'arducam ; l'imx708
// converge d'ailleurs vers ~771 en autofocus, une tout autre valeur. On garde
// donc l'AF sur le grand angle, faute de l'avoir calibré.
//
// Chaîne vide = autofocus. Surcharge : LENS_FOCUS_NORMAL / LENS_FOCUS_WIDE.
const LENS_FOCUS = {
  normal: process.env.LENS_FOCUS_NORMAL ?? '',
  wide: process.env.LENS_FOCUS_WIDE ?? '',
};

// Fichiers de calibration libcamera propres à la borne, PAR OBJECTIF (la
// variable LIBCAMERA_RPI_TUNING_FILE vaut pour tout le processus : on ne la
// pose donc que pour le capteur concerné, sinon l'imx708 chargerait la
// calibration de l'arducam).
//
// POURQUOI (2026-09-06) — l'autofocus de l'arducam 64MP se stabilisait
// systématiquement ~25 pas moteur AVANT le point net (407 au lieu de 426), ce
// qui suffisait à diviser la netteté par ~2,6 tant la profondeur de champ est
// étroite ici. Ce n'était ni la plage de recherche (`--autofocus-range` ne
// change rien, les trois convergent au même endroit) ni la finesse du pas
// (`step_fine` réduit seul : aucun effet) : ce sont les données de détection de
// phase (PDAF) du module qui biaisaient la décision. `pdaf_gain: 0` +
// `pdaf_frames: 0` forcent une mise au point par contraste pur.
// Mesuré, deux essais reproductibles : moteur 428, netteté 32,2 et 31,9, contre
// 32,8 pour la meilleure position fixe (426) et 12,4 pour l'AF d'origine.
// Le fichier est une copie de /usr/share/libcamera/ipa/rpi/pisp/arducam_64mp.json
// avec ce seul bloc `rpi.af` modifié — à re-synchroniser si libcamera est mis à
// jour de façon significative.
const TUNING_FILES = {
  normal: path.join(__dirname, 'tuning', 'arducam_64mp.json'),
};

// Association objectif → capteur, par NOM de capteur (et non plus par libellé
// V4L2, indiscernable). `rpicam-vid --list-cameras` donne l'index réel.
const LENS_SENSORS = {
  normal: ['arducam_64mp', 'arducam'],   // 64MP Arducam Hawkeye
  wide: ['imx708'],                       // grand angle
};

let cameras = [];        // [{ index, sensor, lens }] découvert au démarrage
let proc = null;         // rpicam-vid en cours
let clients = [];        // réponses HTTP abonnées au flux MJPEG
let currentLens = null;
let port = 0;

/**
 * Découvre les caméras via `rpicam-vid --list-cameras` et les associe aux
 * objectifs par nom de capteur. Fiable au reboot, contrairement à l'ordre
 * d'énumération de Chromium.
 */
function listCameras() {
  return new Promise((resolve) => {
    execFile('rpicam-vid', ['--list-cameras'], (err, stdout, stderr) => {
      const out = `${stdout || ''}\n${stderr || ''}`;
      const found = [];
      // Lignes du type : "1 : arducam_64mp [9248x6944 10-bit RGGB] (/base/...)"
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s*:\s*(\S+)\s*\[/.exec(line);
        if (!m) continue;
        const index = Number(m[1]);
        const sensor = m[2].toLowerCase();
        const lens = Object.keys(LENS_SENSORS).find((l) =>
          LENS_SENSORS[l].some((s) => sensor.includes(s))
        );
        found.push({ index, sensor, lens: lens || null });
      }
      cameras = found;
      console.log('[camera] capteurs détectés :', found.map((c) => `${c.index}=${c.sensor}→${c.lens || '?'}`).join(' '));
      resolve(cameras);
    });
  });
}

/** Objectifs réellement associés à un capteur détecté (bouton grisé sinon). */
function availableLenses() {
  return cameras.filter((c) => c.lens).map((c) => c.lens);
}

/**
 * Ouvre le flux d'un objectif. Un seul rpicam-vid vit à la fois : on arrête
 * proprement le précédent avant d'en lancer un autre (bascule d'objectif).
 */
function start(lens) {
  const cam = cameras.find((c) => c.lens === lens);
  if (!cam) throw new Error(`Aucune caméra pour l'objectif "${lens}"`);
  const index = cam.index;
  stop();
  currentLens = lens;

  // Mise au point de CET objectif : position fixe calibrée, ou '' pour l'AF.
  const focus = LENS_FOCUS[lens] || '';

  const args = [
    '--camera', String(index),
    '--codec', 'mjpeg',
    '--width', String(STREAM_WIDTH),
    '--height', String(STREAM_HEIGHT),
    '--framerate', String(STREAM_FPS),
    '-t', '0',            // sans limite de durée
    '-n',                 // pas de fenêtre d'aperçu native
    '--flush',            // pousser chaque image sans attendre le buffer
    // Qualité JPEG du flux. rpicam-vid encode à 50/100 PAR DÉFAUT, et comme la
    // photo est capturée depuis ce flux (invariant : ce que l'invité voit est ce
    // qu'il obtient), elle héritait de ces artefacts — cause n°1 du flou
    // constaté le 2026-09-06. 90 est un bon compromis netteté / débit.
    '--quality', String(STREAM_QUALITY),
    // Débruitage : `auto` lisse la texture fine (peau, cheveux, tissu) car il
    // est réglé pour la vidéo. `cdn_hq` préserve le détail, ce qui compte ici
    // puisque chaque image est une photo potentielle.
    '--denoise', DENOISE,
    // Autofocus. Les deux capteurs en ont un ; sans pilotage explicite l'image
    // reste floue (constaté sur le matériel). `--autofocus-range normal` exclut
    // les distances macro, que personne n'utilise sur une borne.
    ...(focus
      ? ['--autofocus-mode', 'manual', '--lens-position', focus]
      : ['--autofocus-mode', 'continuous',
         // `normal` — mais PAS celui du fichier système : la plage `normal` de
         // notre calibration locale est resserrée sur la bande utile d'une
         // borne (5,4 à 8,0, soit moteur 368-546, mesuré net entre 402 et 453).
         // `full` laissait l'autofocus accrocher un premier plan proche — une
         // main tendue devant l'objectif suffisait à rendre toute l'image floue
         // (constaté le 2026-09-08). Bornée ainsi, la mise au point continue de
         // s'adapter à la distance des invités sans pouvoir partir au ras de
         // l'objectif.
         '--autofocus-range', 'normal',
         ...(AF_WINDOW ? ['--autofocus-window', AF_WINDOW] : [])]),
    '-o', '-',
  ];
  console.log(`[camera] rpicam-vid ${args.join(' ')}`);
  const tuning = TUNING_FILES[lens];
  proc = spawn('rpicam-vid', args, {
    env: tuning ? { ...process.env, LIBCAMERA_RPI_TUNING_FILE: tuning } : process.env,
  });

  // rpicam-vid émet des JPEG concaténés : on les redécoupe (FFD8 … FFD9) pour
  // les pousser en multipart aux clients abonnés.
  let buf = Buffer.alloc(0);
  proc.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const start = buf.indexOf(SOI);
      if (start < 0) { buf = Buffer.alloc(0); break; }
      const end = buf.indexOf(EOI, start + 2);
      if (end < 0) { if (start > 0) buf = buf.subarray(start); break; }
      broadcast(buf.subarray(start, end + 2));
      buf = buf.subarray(end + 2);
    }
  });
  proc.stderr.on('data', (d) => {
    const s = d.toString().trim();
    if (/error|ERROR/.test(s)) console.log('[rpicam] ' + s);
  });
  proc.on('exit', (code, signal) => {
    if (signal !== 'SIGTERM') console.log(`[camera] rpicam-vid terminé (code=${code}, signal=${signal})`);
  });

  // `afWindow` est remonté au renderer pour que l'aperçu puisse dessiner la
  // zone réellement mesurée par l'autofocus (repère de diagnostic). `null` en
  // mise au point fixe : il n'y a alors plus aucune zone de mesure.
  // `null` dès qu'il n'y a pas de zone à représenter : mise au point fixe, ou
  // autofocus plein cadre. Sans le test sur AF_WINDOW, `''.split(',')` donnait
  // `[0]` et l'aperçu dessinait un rectangle aux dimensions NaN — donc aucun
  // indicateur visible alors que l'autofocus fonctionnait.
  const afWindow = focus || !AF_WINDOW ? null : AF_WINDOW.split(',').map(Number);
  return {
    lens, index, sensor: cam.sensor,
    width: STREAM_WIDTH, height: STREAM_HEIGHT,
    afWindow, lensPosition: focus || null,
    // Réglages réellement appliqués, affichés dans le panneau de diagnostic :
    // on lit ce que rpicam-vid a reçu, pas une copie saisie côté interface.
    settings: {
      fps: STREAM_FPS, quality: STREAM_QUALITY, denoise: DENOISE,
      tuning: TUNING_FILES[lens] ? 'corrigé' : 'système',
    },
  };
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

function broadcast(jpeg) {
  for (const res of clients) {
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
    res.write(jpeg);
    res.write('\r\n');
  }
}

function stop() {
  if (proc) {
    proc.kill('SIGTERM');
    proc = null;
  }
  currentLens = null;
}

/**
 * Démarre le serveur MJPEG sur un port éphémère de la boucle locale. Ce n'est
 * PAS un retour du backend HTTP (SPECIFICATION.md §12) : c'est un tuyau interne
 * entre le processus principal et le renderer, non joignable de l'extérieur.
 */
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (!req.url.startsWith('/stream')) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-store',
        // Le renderer lit ce flux par `fetch` depuis l'origine `app://local`
        // (pour décoder lui-même les images, cf. camera.service.ts) : sans cet
        // en-tête, Chromium bloque la requête par CORS. Sans risque, le serveur
        // n'écoutant que sur la boucle locale.
        'Access-Control-Allow-Origin': '*',
        Connection: 'close',
      });
      clients.push(res);
      req.on('close', () => { clients = clients.filter((c) => c !== res); });
    });
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      console.log(`[camera] flux MJPEG sur 127.0.0.1:${port}`);
      resolve(port);
    });
  });
}

/** URL du flux. Le paramètre `lens` force le rechargement de l'<img> à la bascule. */
function streamUrl(lens) {
  return `http://127.0.0.1:${port}/stream?lens=${lens}&t=${Date.now()}`;
}

module.exports = {
  STREAM_WIDTH, STREAM_HEIGHT,
  listCameras, availableLenses, start, stop, startServer, streamUrl,
  getCurrentLens: () => currentLens,
};
