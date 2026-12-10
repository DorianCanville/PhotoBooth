// PhotoBooth — appareil photo Canon EOS R10 : aperçu HDMI + photo USB.
//
// ARCHITECTURE (2026-12-06, SPECIFICATION.md §3 et §13.6)
// ──────────────────────────────────────────────────────
//   - APERÇU 'hdmi' (normal) : la sortie HDMI du R10 arrive sur un boîtier de
//     capture UVC, lu DIRECTEMENT par le renderer (`getUserMedia` + <video>,
//     camera.service.ts). Ce module n'a alors AUCUN processus d'aperçu.
//     (Un premier essai le lisait ici avec ffmpeg et le passait par le tuyau
//     MJPEG + canvas : 43 i/s max en 1080p, contre 60 pour le <video>.)
//   - APERÇU DE SECOURS 'usb' : `gphoto2 --capture-movie --stdout` (live view
//     PTP ~960×640), redécoupé (SOI/EOI) et servi en multipart/x-mixed-replace
//     sur 127.0.0.1. Le renderer n'y bascule que sans image HDMI, avec un
//     avertissement.
//   - PHOTO : gphoto2 par USB (24 MP, 6000×4000). En HDMI, l'aperçu N'EST PAS
//     coupé pendant la prise (mesuré : ~0,25 s de noir à l'obturation).
//
// CONTRAINTE USB : l'appareil ne sert qu'UN processus gphoto2 à la fois. En
// secours USB seulement, on arrête donc le live view (SIGINT) pour déclencher,
// puis on le relance.
//
// INVARIANTS :
//   - UN SEUL processus gphoto2 vivant à tout instant (verrou `busy`) ;
//   - PAS de relance en boucle : 3 échecs de suite → on s'arrête et on publie
//     l'erreur (§13.2). Un flux qui a livré des images remet le compteur à 0.
//   - Exécution par spawn/execFile, JAMAIS par un shell ; fichiers temporaires
//     supprimés après lecture.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const GPHOTO = process.env.GPHOTO2 || 'gphoto2';
// Délai maximal d'un déclenchement + téléchargement (§12.3). Un 24 MP JPEG fine
// fait ~8-12 Mo : ~2 s en USB 2, AF compris.
const CAPTURE_TIMEOUT_MS = Number(process.env.CAMERA_CAPTURE_TIMEOUT_MS || 10000);
// Temps laissé à gphoto2 pour refermer la session PTP après SIGINT.
const STOP_GRACE_MS = 3000;
const MAX_LIVE_RETRIES = 3;
// Réglages gphoto2 optionnels appliqués au déclenchement, ex. :
//   CAMERA_CAPTURE_CONFIG="capturetarget=0"  (RAM de l'appareil, pas de carte SD)
// Vide par défaut : la configuration de l'appareil (JPEG L fine) fait foi.
const CAPTURE_CONFIG = (process.env.CAMERA_CAPTURE_CONFIG || '')
  .split(/[;\s]+/).filter(Boolean);
// Méthode de déclenchement :
//  - 'immediate' (défaut) : `eosremoterelease=Immediate` puis attente du fichier.
//    L'appareil déclenche SANS refaire de mise au point « mi-course » : il
//    garde celle de son AF continu de visée. Mesuré le 2026-11-28 sur le R10 :
//    1,15 s déclenchement + transfert, photo nette.
//  - 'af' : `--capture-image-and-download` (mi-course AF puis déclenchement).
//    Sur le R10 il échouait SYSTÉMATIQUEMENT (« Canon EOS Capture failed to
//    release: Perhaps no focus? ») sur une scène pourtant nette — conservé
//    seulement pour comparaison : CAMERA_CAPTURE_MODE=af.
const CAPTURE_MODE = process.env.CAMERA_CAPTURE_MODE || 'immediate';
// Autofocus explicite juste avant le déclenchement (`autofocusdrive=1`) : le
// R10 est en « AI Focus » mais son AF continu photo est coupé, rien ne
// garantissait donc une mise au point sur l'invité. Mesuré le 2026-11-28 :
// l'AF a lieu (événements « Focus Info »), +0,3-0,5 s → 1,5-1,7 s au total.
// Désactivable : CAMERA_AF_BEFORE_SHOT=0.
const AF_BEFORE_SHOT = process.env.CAMERA_AF_BEFORE_SHOT !== '0';
const ENV = { ...process.env, LC_ALL: 'C', LANG: 'C' };

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

let port = 0;              // port du serveur MJPEG local
let clients = [];          // réponses HTTP abonnées au flux
let model = null;          // ex. « Canon EOS R10 »
let usbPort = null;        // ex. « usb:001,004 »
let lastError = null;      // { code, message, hint, raw }
let source = 'hdmi';       // source de l'aperçu : 'hdmi' (normal) ou 'usb' (secours)

let liveProc = null;       // gphoto2 --capture-movie en cours
let liveWanted = false;    // le renderer veut un aperçu
let liveRetries = 0;
let liveRetryTimer = null;
let liveFrames = 0;        // images livrées par le flux courant
let busy = Promise.resolve(); // file des opérations exclusives (capture)
let watchTimer = null;     // surveillance du rebranchement (voir watchReturn)
let capturing = false;

// ── Traduction des erreurs gphoto2 (§12.5) ──────────────────────────────────
function translateError(raw, fallbackCode) {
  const s = String(raw || '');
  const mk = (code, message, hint) => ({ code, message, hint, raw: s.trim().slice(-600) || undefined });
  if (/ENOENT|not found|introuvable/i.test(fallbackCode || '') )
    return mk('missing', 'gphoto2 non installé', 'Installer : sudo apt install gphoto2');
  if (/no camera found|Could not detect any camera|-105/i.test(s))
    return mk('absent', 'Appareil photo non détecté', 'Câble USB débranché ou appareil éteint');
  if (/Could not claim the USB device|-53/i.test(s))
    return mk('busy', 'Appareil occupé',
      "Un autre programme l'utilise (auto-montage gvfs-gphoto2-volume-monitor ?)");
  if (/out of focus|focus/i.test(s) && /fail|error|out of/i.test(s))
    return mk('focus', 'Mise au point impossible', 'Trop sombre ou sujet trop proche');
  if (/card|storage|full|No space/i.test(s) && /error|full|fail|no /i.test(s))
    return mk('card', 'Carte mémoire pleine ou absente', 'Vider / insérer la carte SD');
  if (fallbackCode === 'timeout' || /timeout|I\/O in progress|-110|-7\b/i.test(s))
    return mk('timeout', "L'appareil ne répond pas", "Appareil en veille — désactiver l'extinction auto");
  return mk('other', 'Erreur appareil photo', s.trim().split('\n').pop() || 'Erreur inconnue de gphoto2');
}

function run(args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(GPHOTO, args, { env: ENV, timeout: timeoutMs, killSignal: 'SIGINT', maxBuffer: 4 << 20 },
      (err, stdout, stderr) => resolve({
        err,
        stdout: stdout || '',
        stderr: stderr || '',
        code: err && err.code === 'ENOENT' ? 'ENOENT' : err && err.killed ? 'timeout' : null,
      }));
  });
}

// ── Détection ────────────────────────────────────────────────────────────────
/**
 * `gphoto2 --auto-detect` liste les appareils SANS réclamer l'USB : sûr même
 * pendant le live view.
 */
async function detect() {
  const r = await run(['--auto-detect'], 5000);
  if (r.code === 'ENOENT') {
    model = usbPort = null;
    lastError = translateError('', 'ENOENT');
    console.log('[camera] gphoto2 absent');
    return status();
  }
  // Format :  « Canon EOS R10                  usb:001,004 »
  const lines = r.stdout.split('\n');
  const sep = lines.findIndex((l) => /^-{5,}/.test(l));
  const found = lines.slice(sep + 1).map((l) => /^(.*?)\s{2,}(\S+)\s*$/.exec(l)).filter(Boolean);
  if (found.length) {
    [, model, usbPort] = found[0];
    if (lastError && (lastError.code === 'absent' || lastError.code === 'missing')) lastError = null;
  } else {
    model = usbPort = null;
    lastError = translateError('no camera found');
  }
  console.log(`[camera] détecté : ${model ? `${model} (${usbPort})` : 'aucun appareil'}`);
  return status();
}

function status() {
  return {
    connected: !!model,
    model,
    port: usbPort,
    live: !!liveProc && liveFrames > 0,
    source,
    lastError,
  };
}

// ── Live view ────────────────────────────────────────────────────────────────
function broadcast(jpeg) {
  for (const res of clients) {
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
    res.write(jpeg);
    res.write('\r\n');
  }
}

/** Live view USB (secours uniquement : en HDMI, l'aperçu est dans le renderer). */
function spawnLive() {
  if (liveProc || !liveWanted || capturing || source !== 'usb') return;
  clearTimeout(liveRetryTimer);
  liveFrames = 0;
  const proc = spawn(GPHOTO, ['--capture-movie', '--stdout'], { env: ENV });
  liveProc = proc;
  let errText = '';
  let buf = Buffer.alloc(0);

  proc.stdout.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const start = buf.indexOf(SOI);
      if (start < 0) { buf = Buffer.alloc(0); break; }
      const end = buf.indexOf(EOI, start + 2);
      if (end < 0) { if (start > 0) buf = buf.subarray(start); break; }
      broadcast(buf.subarray(start, end + 2));
      buf = buf.subarray(end + 2);
      if (++liveFrames === 1) {
        liveRetries = 0; // le flux fonctionne : compteur d'échecs remis à zéro
        // Une erreur de DÉCLENCHEMENT reste visible en admin même quand le live
        // view repart ; seules les erreurs de live view s'effacent ici.
        if (lastError && !lastError.fromCapture) lastError = null;
        console.log('[camera] live view USB actif');
      }
    }
  });
  proc.stderr.on('data', (d) => { errText = (errText + d.toString()).slice(-4000); });
  proc.on('error', (e) => { errText += `\n${e.code || e.message}`; });
  proc.on('exit', (code, signal) => {
    if (liveProc === proc) liveProc = null;
    proc.emit('pb-exited');
    // Arrêt demandé (capture, stop, quit) : rien à signaler.
    if (proc.pbStopping) return;
    const err = translateError(errText, /ENOENT/.test(errText) ? 'ENOENT' : null);
    console.log(`[camera] live view USB terminé (code=${code}, signal=${signal}) : ${err.message}`);
    if (!liveWanted || capturing) return;
    if (liveRetries >= MAX_LIVE_RETRIES || err.code === 'missing') {
      lastError = err;
      watchReturn();
      return; // pas de relance en boucle (§13.2)
    }
    liveRetries++;
    liveRetryTimer = setTimeout(() => { void detect().then(spawnLive); }, 1000 * liveRetries);
  });
}

/**
 * Après abandon (3 échecs), on ne relance PAS le live view à l'aveugle : on
 * surveille seulement le retour de l'appareil avec `--auto-detect` (qui ne
 * réclame pas l'USB), toutes les 5 s. Dès qu'il réapparaît (rallumé, sorti de
 * veille, rebranché), on relance le live view avec un compteur d'échecs neuf.
 * Sans ça, il fallait redémarrer la borne (constaté le 2026-11-28).
 */
function watchReturn() {
  if (watchTimer || lastError?.code === 'missing') return;
  watchTimer = setInterval(async () => {
    if (!liveWanted || liveProc || capturing) { clearInterval(watchTimer); watchTimer = null; return; }
    await detect();
    if (model && liveWanted && !liveProc && !capturing) {
      clearInterval(watchTimer); watchTimer = null;
      console.log('[camera] appareil revenu : relance du live view');
      liveRetries = 0;
      spawnLive();
    }
  }, 5000);
}

/** Arrête le live view proprement (SIGINT, puis SIGKILL après un délai). */
function killLive() {
  clearTimeout(liveRetryTimer);
  const proc = liveProc;
  if (!proc) return Promise.resolve();
  proc.pbStopping = true;
  return new Promise((resolve) => {
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* déjà mort */ } }, STOP_GRACE_MS);
    proc.once('pb-exited', () => { clearTimeout(t); resolve(); });
    try { proc.kill('SIGINT'); } catch { resolve(); }
  });
}

/** Le renderer demande l'aperçu. Idempotent. */
/**
 * Le renderer demande l'aperçu. Idempotent. `src` = 'hdmi' (défaut : rien à
 * lancer ici, et le live view USB est arrêté s'il tournait) ou 'usb' (secours :
 * live view gphoto2 servi sur le tuyau local).
 */
async function startLive(src) {
  const next = src === 'usb' ? 'usb' : 'hdmi';
  if (next !== source) {
    source = next;
    console.log(`[camera] source de l'aperçu : ${source}`);
    if (lastError && !lastError.fromCapture) lastError = null;
  }
  if (source === 'hdmi') {
    liveWanted = false;
    clearInterval(watchTimer); watchTimer = null;
    await killLive();
    await detect();
    if (model) await restoreHdmiOutput();
  } else {
    liveWanted = true;
    liveRetries = 0;
    if (!model) await detect();
    if (model) spawnLive();
    else watchReturn(); // appareil absent : on attend son retour
  }
  return { url: `http://127.0.0.1:${port}/stream?t=${Date.now()}`, model, source };
}

/**
 * Prépare l'appareil pour l'aperçu HDMI (constaté le 2026-12-06) :
 *  - `output=TFT` : après un live view USB, le R10 reste en sortie « PC » et
 *    N'ENVOIE PLUS RIEN en HDMI, même gphoto2 arrêté (boîtier « No Video ») ;
 *  - `continuousaf=On` : AF continu (il était sur Off → aperçu flou, mise au
 *    point seulement au déclenchement). L'AF juste avant la photo
 *    (AF_BEFORE_SHOT) est conservé ;
 *  - `autopoweroff=0` : jamais d'extinction automatique.
 * Passe par la file `busy` : jamais en même temps qu'une prise.
 */
function restoreHdmiOutput() {
  const job = busy.then(async () => {
    // Numéros de choix (--set-config-index) : « 0 » est à la fois un libellé
    // et un numéro pour autopoweroff. output 1 = « TFT », continuousaf 1 =
    // « On », autopoweroff 7 = « 0 » (jamais d'extinction ; elle était à 600 s
    // et faisait disparaître l'appareil de l'USB).
    const r = await run(['--set-config-index', 'output=1', '--set-config-index', 'continuousaf=1',
      '--set-config-index', 'autopoweroff=7'], 8000);
    if (r.err) console.log(`[camera] préparation HDMI/AF échouée : ${(r.stderr || r.err.message).trim().split('\n').pop()}`);
    else console.log("[camera] appareil prêt : sortie HDMI, AF continu, sans extinction auto");
  });
  busy = job.catch(() => {});
  return job;
}

async function stopLive() {
  liveWanted = false;
  await killLive();
  return true;
}

// ── Déclenchement ────────────────────────────────────────────────────────────
/**
 * Déclenche l'appareil et renvoie le JPEG pleine résolution.
 * Sérialisé : deux appels simultanés s'exécutent l'un après l'autre.
 * Ne lève jamais : renvoie `{ ok:false, error }` pour que le renderer bascule
 * sur la photo de secours prise depuis l'aperçu (§12.3.4).
 */
function capture() {
  const job = busy.then(doCapture, doCapture);
  busy = job.catch(() => {});
  return job;
}

async function doCapture() {
  const t0 = Date.now();
  capturing = true;
  let dir = null;
  try {
    // Le port USB ne sert qu'un gphoto2 : seul le live view USB doit céder.
    if (source === 'usb') await killLive();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-capture-'));
    const trigger = CAPTURE_MODE === 'af'
      ? ['--capture-image-and-download']
      : [...(AF_BEFORE_SHOT ? ['--set-config', 'autofocusdrive=1'] : []),
         '--set-config', 'eosremoterelease=Immediate',
         // S'arrête dès que la photo est ajoutée ET rapatriée. (Avant :
         // CAPTURECOMPLETE — constaté le 2026-12-06 : après une reconnexion
         // USB, le R10 ne l'envoie plus ; la photo arrivait mais gphoto2
         // attendait jusqu'au timeout → échec. FILEADDED : 1,15-1,37 s.)
         '--wait-event-and-download=FILEADDED',
         // Relâche le déclencheur, sinon l'appareil reste « appuyé ».
         '--set-config', 'eosremoterelease=Release Full'];
    const args = [
      ...CAPTURE_CONFIG.flatMap((c) => ['--set-config', c]),
      ...trigger,
      '--force-overwrite',
      '--filename', path.join(dir, 'capture-%n.%C'),
    ];
    const r = await run(args, CAPTURE_TIMEOUT_MS);
    // Un JPEG doit avoir été rapatrié (si l'appareil est en RAW+JPEG, un .cr3
    // arrive aussi : on l'ignore).
    const files = fs.readdirSync(dir);
    const jpg = files.find((f) => /\.jpe?g$/i.test(f));
    if (!jpg) {
      const raw = `${r.stderr}\n${r.stdout}`;
      const error = translateError(
        files.length && !r.err ? `Aucun JPEG reçu (${files.join(', ')}) — régler l'appareil en JPEG` : raw,
        r.code === 'ENOENT' ? 'ENOENT' : r.code,
      );
      lastError = { ...error, fromCapture: true };
      console.log(`[camera] déclenchement échoué : ${error.message} | ${error.raw || ''}`);
      if (error.code === 'absent' || error.code === 'busy') void detect();
      return { ok: false, error };
    }
    const jpeg = fs.readFileSync(path.join(dir, jpg));
    lastError = null;
    const ms = Date.now() - t0;
    console.log(`[camera] photo ${jpg} ${(jpeg.length / 1048576).toFixed(1)} Mo en ${ms} ms`);
    return { ok: true, jpeg, ms };
  } catch (e) {
    const error = translateError(String(e && e.message || e));
    lastError = { ...error, fromCapture: true };
    return { ok: false, error };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    capturing = false;
    if (liveWanted) spawnLive();
  }
}

// ── Serveur MJPEG local ──────────────────────────────────────────────────────
/**
 * Tuyau interne entre le processus principal et le renderer, sur un port
 * éphémère de la boucle locale (PAS un retour du backend HTTP, non joignable
 * de l'extérieur).
 */
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (!req.url.startsWith('/stream')) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-store',
        // Lu par `fetch` depuis l'origine app://local (camera.service.ts).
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

/** À la fermeture de l'app : ne jamais laisser un gphoto2 orphelin. */
function shutdown() {
  liveWanted = false;
  clearInterval(watchTimer);
  clearTimeout(liveRetryTimer);
  if (liveProc) { liveProc.pbStopping = true; try { liveProc.kill('SIGINT'); } catch { /* */ } }
}

module.exports = { detect, status, startLive, stopLive, capture, startServer, shutdown };
