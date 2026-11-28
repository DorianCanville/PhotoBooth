// PhotoBooth — pilotage de l'imprimante (CUPS / Canon SELPHY CP1500).
//
// POURQUOI CE MODULE (incident du 2026-09-09, voir IMPRESSION-FILE-ATTENTE.md)
// ---------------------------------------------------------------------------
// `lp` ne fait qu'EMPILER un travail dans CUPS : il réussit même quand
// l'imprimante est bloquée, hors papier ou débranchée. L'ancien handler
// `print` en déduisait « ok » et marquait la photo `printed = true` alors que
// rien ne sortait. L'utilisateur rappuyait, chaque appui ajoutant un travail :
// 18 travaux empilés en une soirée, puis tout qui sort d'un coup (papier et
// cartouche gâchés).
//
// Ce module corrige les trois causes :
//   1. il VÉRIFIE l'état de l'imprimante avant d'empiler (activée, acceptant,
//      pas de tirage bloqué) et refuse explicitement sinon ;
//   2. il DÉDUPLIQUE : redemander la même photo/variante déjà en file ne crée
//      pas de second travail — dix appuis = un seul tirage ;
//   3. il SUIT le travail jusqu'à sa sortie réelle et ne marque la photo
//      imprimée qu'à ce moment (un travail annulé n'apparaît pas dans
//      `lpstat -W completed`, c'est ce qui permet de les distinguer).
//
// Toutes les commandes sont lancées avec LC_ALL=C : la sortie de `lpstat` est
// localisée, et on parse l'anglais.

const { exec } = require('child_process');

const PRINTER_NAME = process.env.PRINTER_NAME || 'Canon_SELPHY_CP1500';
// Cadrage du tirage (décision 2026-09-06) : la photo est enregistrée en 3:2,
// rapport exact du tirage SELPHY 10×15 — rien à rogner. `Expand` va bord à
// bord sans marge blanche ; `Shrink` (défaut du PPD) ajouterait des marges.
const PRINT_FIT = process.env.PRINT_FIT || 'StpiShrinkOutput=Expand';
// Intervalle de suivi des travaux en cours.
const POLL_MS = Number(process.env.PRINT_POLL_MS || 4000);
// Au-delà, un travail toujours en file est considéré bloqué (un tirage SELPHY
// prend ~45 s ; on laisse large pour une file de plusieurs photos).
const JOB_TIMEOUT_MS = Number(process.env.PRINT_JOB_TIMEOUT_MS || 300000);
// Nombre maximal de travaux en file. Une rafale légitime en dépose plusieurs
// (bouton « Garder & imprimer »), mais au-delà c'est l'emballement du 09/09.
const MAX_QUEUED = Number(process.env.PRINT_MAX_QUEUED || 4);

const ENV = { ...process.env, LC_ALL: 'C', LANG: 'C' };

/** Travaux soumis par l'application, suivis jusqu'à leur sortie.
 *  jobId → { photoId, variant, submittedAt } */
const tracked = new Map();
let pollTimer = null;
/** Appelé quand un travail suivi quitte la file. Branché par main.js. */
let onJobSettled = () => {};

function run(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { env: ENV }, (err, stdout, stderr) =>
      resolve({ err, stdout: stdout || '', stderr: stderr || '' })
    );
  });
}

// ── Lecture de l'état CUPS ───────────────────────────────────────────────────

/** Travaux réellement en attente ou en cours pour cette imprimante. */
async function queuedJobs() {
  const { stdout } = await run(`lpstat -W not-completed -o ${PRINTER_NAME}`);
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      // « Canon_SELPHY_CP1500-20  raspberry  239616  Sat 12 Sep 2026 23:59:54 »
      const m = line.match(/^(\S+)\s+(\S+)\s+(\d+)\s+(.*)$/);
      if (!m) return null;
      // LC_ALL=C → « Sat Sep 12 23:59:54 2026 », que Date sait lire ; c'est
      // cette date qui permet de repérer un tirage bloqué même après un
      // redémarrage de l'application (le suivi en mémoire est perdu, pas la file).
      const t = Date.parse(m[4]);
      return {
        id: m[1],
        user: m[2],
        size: Number(m[3]),
        submitted: m[4],
        ageMs: Number.isNaN(t) ? null : Date.now() - t,
      };
    })
    .filter(Boolean);
}

/** Identifiants des travaux réellement sortis. Un travail annulé ou abandonné
 *  n'y figure PAS : c'est ainsi qu'on distingue « imprimé » de « annulé ». */
async function completedJobIds() {
  const { stdout } = await run(`lpstat -W completed -o ${PRINTER_NAME}`);
  return new Set(
    stdout
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter(Boolean)
  );
}

/** État de la file : activée ? acceptant les requêtes ? que fait-elle ? */
async function printerState() {
  const [p, a] = await Promise.all([
    run(`lpstat -p ${PRINTER_NAME}`),
    run(`lpstat -a ${PRINTER_NAME}`),
  ]);
  const head = p.stdout.split('\n')[0] || '';
  const known = /^printer\s/.test(head);
  return {
    known,
    // « disabled since … » : CUPS a arrêté la file, typiquement après un échec.
    enabled: known && !/disabled since/i.test(head),
    accepting: /(^|\s)accepting requests/i.test(a.stdout) && !/not accepting/i.test(a.stdout),
    printing: /now printing/i.test(head),
    raw: head.trim(),
  };
}

/**
 * Vue complète pour l'interface (galerie, admin) : file, état, et diagnostic
 * prêt à afficher. `blocked` répond à la seule question qui compte avant
 * d'empiler un tirage : est-ce que ça peut sortir ?
 */
async function status() {
  const [state, jobs] = await Promise.all([printerState(), queuedJobs()]);
  const stalled = jobs.filter((j) => j.ageMs !== null && j.ageMs > JOB_TIMEOUT_MS);
  let blocked = null;
  if (!state.known) blocked = `Imprimante « ${PRINTER_NAME} » inconnue de CUPS.`;
  else if (!state.enabled) blocked = 'File d\'attente arrêtée par CUPS (imprimante en erreur).';
  else if (!state.accepting) blocked = 'L\'imprimante n\'accepte plus de travaux.';
  else if (stalled.length > 0)
    blocked = `Un tirage est bloqué depuis plus de ${Math.round(JOB_TIMEOUT_MS / 60000)} min. Vide la file avant de réessayer.`;
  else if (jobs.length >= MAX_QUEUED)
    blocked = `${jobs.length} tirages déjà en attente. Attends qu'ils sortent.`;

  return {
    printer: PRINTER_NAME,
    ...state,
    jobs,
    queued: jobs.length,
    tracked: [...tracked.entries()].map(([id, j]) => ({ id, ...j })),
    stalled: stalled.length,
    oldestJobAgeMs: jobs.reduce((a, j) => (j.ageMs > a ? j.ageMs : a), 0),
    blocked,
    maxQueued: MAX_QUEUED,
  };
}

// ── Soumission d'un tirage ───────────────────────────────────────────────────

/**
 * Empile UN tirage, après vérification. Résout dès que CUPS a accepté le
 * travail (quelques dizaines de ms) — la sortie réelle est suivie ensuite par
 * `poll()`, qui appelle `onJobSettled`. L'interface ne doit donc PAS considérer
 * la photo imprimée sur ce retour.
 *
 * Rejette avec un message lisible si l'imprimante ne peut rien sortir.
 */
async function submit(filePath, { photoId, variant }) {
  // (2) Déduplication : même photo, même variante, déjà en file → pas de
  // second travail. C'est ce qui absorbe les appuis répétés.
  for (const [id, j] of tracked) {
    if (j.photoId === photoId && j.variant === variant) {
      return { ok: true, duplicate: true, jobId: id };
    }
  }

  // (1) Refus explicite plutôt qu'un « ok » mensonger.
  const st = await status();
  if (st.blocked) {
    const err = new Error(st.blocked);
    err.printerStatus = st;
    throw err;
  }

  const { err, stdout, stderr } = await run(
    `lp -d ${PRINTER_NAME} -n 1 -o ${PRINT_FIT} "${filePath}"`
  );
  if (err) throw new Error((stderr || stdout || 'Échec de l\'envoi à l\'imprimante').trim());

  // « request id is Canon_SELPHY_CP1500-21 (1 file(s)) »
  const jobId = (stdout.match(/request id is (\S+)/) || [])[1] || null;
  if (jobId) {
    tracked.set(jobId, { photoId, variant, submittedAt: Date.now() });
    startPolling();
  }
  return { ok: true, jobId, queued: st.queued + 1, jobInfo: stdout.trim() };
}

// ── Suivi jusqu'à la sortie réelle ───────────────────────────────────────────

async function poll() {
  if (tracked.size === 0) return stopPolling();
  const jobs = await queuedJobs();
  const stillQueued = new Set(jobs.map((j) => j.id));
  const gone = [...tracked.keys()].filter((id) => !stillQueued.has(id));
  if (gone.length > 0) {
    const done = await completedJobIds();
    for (const id of gone) {
      const job = tracked.get(id);
      tracked.delete(id);
      // (3) Sorti pour de vrai, ou annulé/abandonné ?
      const state = done.has(id) ? 'done' : 'failed';
      try {
        onJobSettled({ jobId: id, state, ...job });
      } catch {
        /* ne jamais laisser une erreur de callback arrêter le suivi */
      }
    }
  }
  if (tracked.size === 0) stopPolling();
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    poll().catch(() => {});
  }, POLL_MS);
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

// ── Dépannage (exposé dans l'admin, derrière le PIN) ─────────────────────────

/** Vide la file : annule tous les travaux, y compris ceux qu'on ne suit pas. */
async function cancelAll() {
  const before = await queuedJobs();
  const { err, stderr } = await run(`cancel -a ${PRINTER_NAME}`);
  if (err) throw new Error((stderr || 'Échec de l\'annulation').trim());
  for (const [id, job] of [...tracked]) {
    tracked.delete(id);
    try {
      onJobSettled({ jobId: id, state: 'failed', ...job });
    } catch {}
  }
  stopPolling();
  return { cancelled: before.length, jobs: before.map((j) => j.id) };
}

/** Réactive une file arrêtée par CUPS après une erreur. */
async function reset() {
  const a = await run(`cupsenable ${PRINTER_NAME}`);
  const b = await run(`cupsaccept ${PRINTER_NAME}`);
  if (a.err || b.err) {
    throw new Error((a.stderr || b.stderr || 'Échec de la réactivation').trim());
  }
  return status();
}

module.exports = {
  PRINTER_NAME,
  status,
  submit,
  cancelAll,
  reset,
  set onSettled(fn) {
    onJobSettled = typeof fn === 'function' ? fn : () => {};
  },
  /** Arrêt propre (fermeture de l'application). */
  stop: stopPolling,
};
