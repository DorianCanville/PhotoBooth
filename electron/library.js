// Bibliothèque de photos (spéc §7, refonte du 2026-12-23) : UN SEUL stockage,
// le dossier « Photos PhotoBooth » du Bureau ('pc') ou de la clé ('usb').
// La galerie lit directement ces dossiers :
//   <journée midi→midi>/avec-deco/AAAA-MM-JJ_HHhMMmSS.jpg      photo décorée
//   <journée>/sans-deco/<même nom>.jpg                         photo brute
//     (photo prise SANS déco : seulement dans sans-deco/, jamais en double)
//   <journée>/sans-deco/<même nom>-1.jpg … -4.jpg              photomaton
//   .photobooth/photos.json   états d'impression, photomaton (accessoire)
//   .photobooth/thumbs/       miniatures (régénérées si absentes)
// Tout est ASYNCHRONE : une clé lente ne doit jamais figer la borne.
const fsp = require('fs/promises');
const path = require('path');
const usb = require('./usb');

const NAME = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)h(\d\d)m(\d\d)(?:_(\d+))?$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const FILE = /^(\d{4}-\d\d-\d\d\/(avec|sans)-deco\/[\w-]+\.jpe?g|\.photobooth\/thumbs\/[\w-]+\.jpg)$/i;
const DECO = 'avec-deco', RAW = 'sans-deco', META = '.photobooth';
const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const has = (b) => !!(b && b.length);

let pcRoot = null;
let destOf = () => 'pc';
/** `root` : dossier du Bureau ; `dest()` : réglage 'pc' | 'usb' | 'both'. */
function init({ root, dest }) { pcRoot = root; destOf = dest; }

let keyRoot = null; // dernière clé vue : sert les images sans relancer lsblk
async function rootOf(store) {
  if (store === 'pc') return pcRoot;
  const k = await usb.key();
  if (!k) throw new Error('aucune clé USB');
  if (k.error) throw new Error(k.error);
  keyRoot = path.join(k.mount, path.basename(pcRoot));
  return keyRoot;
}
/** Stockage lu par la galerie : la clé si elle est choisie ET utilisable. */
async function activeStore() {
  if (destOf() !== 'usb') return 'pc';
  try { await rootOf('usb'); return 'usb'; } catch { return 'pc'; }
}

const names = async (dir) => { try { return await fsp.readdir(dir); } catch { return []; } };
const jpgs = (list) => list.filter((f) => /\.jpe?g$/i.test(f) && !f.startsWith('.'));
const stem = (f) => f.replace(/\.[^.]+$/, '');

/** Écrit puis renomme : jamais de JPEG tronqué sous son nom définitif. */
async function place(file, write) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    await write(tmp);
    await fsp.rename(tmp, file);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// ── Index accessoire (.photobooth/photos.json) ───────────────────────────────
const indexFile = (root) => path.join(root, META, 'photos.json');
async function readIndex(root) {
  let raw;
  try { raw = await fsp.readFile(indexFile(root), 'utf-8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    console.error('[photos] index illisible, copie conservée :', indexFile(root));
    await fsp.copyFile(indexFile(root), `${indexFile(root)}.corrupt`).catch(() => {});
    return {};
  }
}
let indexChain = Promise.resolve(); // lecture-modification-écriture une à la fois
function updateIndex(root, change) {
  const p = indexChain.then(async () => {
    const idx = await readIndex(root);
    change(idx);
    await place(indexFile(root), (tmp) => fsp.writeFile(tmp, JSON.stringify(idx)));
  });
  indexChain = p.catch(() => {});
  return p;
}

// ── Lecture ──────────────────────────────────────────────────────────────────
function takenAt(base) {
  const [, y, mo, d, h, mi, s, n] = NAME.exec(base);
  return new Date(+y, mo - 1, +d, +h, +mi, +s, n ? Math.min(+n, 999) : 0);
}
const thumbName = (base, raw) => `${base}${raw ? '_sans' : ''}.jpg`;

/** Fichiers d'une journée, regroupés par photo : base → { deco, raw, extras }.
 *  `deco` null = photo prise sans déco (elle n'existe que dans sans-deco/). */
async function dayFiles(root, day) {
  const [decos, raws] = await Promise.all([DECO, RAW].map((d) => names(path.join(root, day, d)).then(jpgs)));
  const map = new Map();
  for (const f of decos) if (NAME.test(stem(f))) map.set(stem(f), { deco: f, raw: null, extras: [] });
  for (const f of raws) {
    const b = stem(f);
    if (map.has(b)) map.get(b).raw = f;
    else if (NAME.test(b)) map.set(b, { deco: null, raw: f, extras: [] });
    else { const m = /^(.+)-\d$/.exec(b); if (m && map.has(m[1])) map.get(m[1]).extras.push(f); }
  }
  return map;
}
function toPhoto(store, day, base, f, info, thumbs) {
  const at = (dir, file) => `${store}/${day}/${dir}/${file}`;
  const thumb = (raw) => (thumbs.has(thumbName(base, raw)) ? `${store}/${META}/thumbs/${thumbName(base, raw)}` : undefined);
  return {
    printed: false, ...info,
    id: `${store}:${day}/${base}`,
    filename: f.deco ? at(DECO, f.deco) : at(RAW, f.raw),
    // Version SANS déco d'une photo décorée ; absent s'il n'y a qu'une version
    // (photo prise sans déco, photomaton) → pas de bascule en galerie.
    filenameRaw: f.deco && f.raw ? at(RAW, f.raw) : undefined,
    filenameThumb: thumb(false),
    filenameThumbRaw: f.deco && f.raw ? thumb(true) : undefined,
    createdAt: takenAt(base).toISOString(),
  };
}
async function listStore(store, onlyDay) {
  const root = await rootOf(store);
  const [days, idx, thumbs] = await Promise.all([
    onlyDay ? [onlyDay] : names(root).then((l) => l.filter((d) => DAY.test(d))),
    readIndex(root), names(path.join(root, META, 'thumbs')).then((l) => new Set(l)),
  ]);
  const out = await Promise.all(days.map(async (day) =>
    [...await dayFiles(root, day)].map(([base, f]) => toPhoto(store, day, base, f, idx[base], thumbs))));
  return out.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
const list = async () => listStore(await activeStore());

function parseId(id) {
  const m = /^(pc|usb):(\d{4}-\d\d-\d\d)\/([\w]+(?:-[\w]+)*)$/.exec(String(id));
  if (!m || !NAME.test(m[3])) throw new Error('Photo introuvable');
  return { store: m[1], day: m[2], base: m[3] };
}
async function get(id) {
  const { store, day } = parseId(id);
  return (await listStore(store, day)).find((p) => p.id === id) || null;
}
/** Chemin réel d'un `filename` donné au renderer, ou null. */
function resolve(rel) {
  const m = /^(pc|usb)\/(.+)$/.exec(String(rel));
  const root = m && (m[1] === 'pc' ? pcRoot : keyRoot);
  return root && FILE.test(m[2]) ? path.join(root, m[2]) : null;
}
function read(rel) {
  const p = resolve(rel);
  if (!p) throw new Error('Fichier photo introuvable');
  return fsp.readFile(p);
}

// ── Écriture ─────────────────────────────────────────────────────────────────
async function saveTo(store, date, { deco, raw, thumb, thumbRaw, extras, page }) {
  const root = await rootOf(store);
  const day = ymd(new Date(date.getTime() - 12 * 3600 * 1000)); // midi → midi
  const stamp = `${ymd(date)}_${pad2(date.getHours())}h${pad2(date.getMinutes())}m${pad2(date.getSeconds())}`;
  // Suffixe _2, _3… si la seconde est déjà prise.
  const taken = new Set((await Promise.all([DECO, RAW].map((d) => names(path.join(root, day, d))))).flat()
    .map((f) => stem(f).replace(/-\d$/, (x, i) => (i > 10 ? '' : x))));
  let base = stamp;
  for (let i = 2; taken.has(base); i++) base = `${stamp}_${i}`;
  const burst = !!(extras && extras.length);
  // Sans déco, les deux versions sont la même image : une seule est écrite.
  const plain = !burst && has(raw) && Buffer.compare(raw, deco) === 0;
  const files = [
    [path.join(day, DECO, `${base}.jpg`), plain ? null : deco],
    ...(burst
      ? extras.map((b, i) => [path.join(day, RAW, `${base}-${i + 1}.jpg`), b])
      : [[path.join(day, RAW, `${base}.jpg`), raw]]),
    [path.join(META, 'thumbs', thumbName(base, false)), thumb],
    [path.join(META, 'thumbs', thumbName(base, true)), burst || plain ? null : thumbRaw],
  ].filter(([, b]) => has(b));
  const written = [];
  try {
    for (const [rel, buf] of files) {
      const file = path.join(root, rel);
      await place(file, (tmp) => fsp.writeFile(tmp, buf));
      written.push(file);
    }
    if (page) await updateIndex(root, (idx) => { idx[base] = { ...idx[base], page: true }; });
  } catch (e) {
    await Promise.all(written.map((f) => fsp.rm(f, { force: true }).catch(() => {})));
    throw e;
  }
  return get(`${store}:${day}/${base}`);
}

// Photos qui n'ont pas pu aller sur la clé depuis le démarrage (onglet Stockage).
const missed = { count: 0, error: null };
function miss(e) {
  console.error('[photos] clé USB :', e.message);
  missed.count++;
  missed.error = e.code === 'ENOSPC' ? 'clé pleine' : e.message;
}
const saveToKey = (date, parts) => usb.track(async () => {
  const photo = await saveTo('usb', date, parts);
  // Vidage du cache en arrière-plan : l'invité n'attend pas la clé.
  void usb.track(() => usb.flush()).catch((e) => console.error('[photos] sync clé :', e.message));
  return photo;
});

/** Enregistre une prise là où le réglage le dit. Jamais de photo perdue : si le
 *  stockage choisi échoue, l'autre prend le relais. */
const save = (parts) => usb.track(() => doSave(parts)); // suivi : la fermeture attend
async function doSave(parts) {
  if (!has(parts.deco)) throw new Error('deco required');
  const date = new Date();
  const dest = destOf();
  if (dest === 'usb') {
    try { return await saveToKey(date, parts); } catch (e) { miss(e); }
    return saveTo('pc', date, parts);
  }
  if (dest === 'pc') return saveTo('pc', date, parts);
  let photo;
  try { photo = await saveTo('pc', date, parts); } catch (e) {
    console.error('[photos] écriture sur le PC échouée :', e);
    return saveToKey(date, parts);
  }
  saveToKey(date, parts).catch(miss);
  return photo;
}

/** Fichiers d'une photo, relatifs à la racine. */
const filesOf = (day, f) => [...(f.deco ? [path.join(day, DECO, f.deco)] : []),
  ...[f.raw, ...f.extras].filter(Boolean).map((x) => path.join(day, RAW, x))];

async function removeFrom(store, day, base) {
  const root = await rootOf(store);
  const f = (await dayFiles(root, day)).get(base);
  if (!f) return false;
  for (const x of filesOf(day, f)) await fsp.rm(path.join(root, x), { force: true });
  for (const r of [false, true]) await fsp.rm(path.join(root, META, 'thumbs', thumbName(base, r)), { force: true });
  await updateIndex(root, (idx) => { delete idx[base]; });
  // Journée vidée : retirer ses dossiers (rmdir refuse un dossier non vide).
  for (const d of [path.join(day, DECO), path.join(day, RAW), day]) await fsp.rmdir(path.join(root, d)).catch(() => {});
  return true;
}
/** Suppression depuis la galerie ; en « Les deux », aussi sur l'autre stockage. */
async function remove(id) {
  const { store, day, base } = parseId(id);
  const other = store === 'pc' ? 'usb' : 'pc';
  const done = await removeFrom(store, day, base);
  if (destOf() === 'both') await removeFrom(other, day, base).catch(() => {});
  return done;
}

async function setThumbs(id, { thumb, thumbRaw } = {}) {
  const { store, base } = parseId(id);
  if (!await get(id)) return null;
  const root = await rootOf(store);
  for (const [buf, raw] of [[thumb, false], [thumbRaw, true]]) {
    if (has(buf)) await place(path.join(root, META, 'thumbs', thumbName(base, raw)), (tmp) => fsp.writeFile(tmp, buf));
  }
  return get(id);
}
async function setInfo(id, patch) {
  const { store, base } = parseId(id);
  if (!await get(id)) return; // supprimée pendant son tirage : ne pas recréer sa ligne
  await updateIndex(await rootOf(store), (idx) => { idx[base] = { ...idx[base], ...patch }; });
}

/**
 * Ménage : retire lignes d'index et miniatures dont la photo n'existe plus
 * (supprimée à la main). Ne touche JAMAIS aux photos. Au moindre dossier
 * illisible, on abandonne : une erreur de lecture ne doit pas passer pour
 * « plus de photos ».
 */
async function tidy(store) {
  const root = await rootOf(store);
  const ls = (dir) => fsp.readdir(dir).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
  // Accessoires listés AVANT les photos : une prise faite pendant le ménage
  // n'y figure pas encore, elle ne peut pas passer pour un reste.
  const thumbs = jpgs(await ls(path.join(root, META, 'thumbs')));
  const lines = Object.keys(await readIndex(root));
  if (!thumbs.length && !lines.length) return { thumbs: 0, lines: 0 };
  const alive = new Set();
  for (const day of (await fsp.readdir(root)).filter((d) => DAY.test(d))) {
    for (const d of [DECO, RAW]) for (const f of await ls(path.join(root, day, d))) alive.add(stem(f));
  }
  const oldThumbs = thumbs.filter((t) => !alive.has(stem(t).replace(/_sans$/, '')));
  const oldLines = lines.filter((b) => !alive.has(b));
  for (const t of oldThumbs) await fsp.rm(path.join(root, META, 'thumbs', t), { force: true });
  if (oldLines.length) await updateIndex(root, (idx) => { for (const b of oldLines) delete idx[b]; });
  return { thumbs: oldThumbs.length, lines: oldLines.length };
}

/** Poids moyen d'une photo sur les 20 dernières, ou null. */
async function averageBytes() {
  const last = (await list()).slice(-20);
  const sizes = await Promise.all(last.map(async (p) => {
    const files = new Set([p.filename, p.filenameRaw].filter(Boolean));
    const st = await Promise.all([...files].map((f) => fsp.stat(resolve(f)).then((s) => s.size, () => 0)));
    return st.reduce((a, b) => a + b, 0);
  }));
  return sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : null;
}

// ── PC → clé, par soirée ─────────────────────────────────────────────────────
const progress = { done: 0, total: 0 };
const checkDays = (days) => [...new Set(days)].filter((d) => DAY.test(d));

/** Soirées présentes sur le PC : nombre de photos, première et dernière photo, déjà copiées. */
async function days() {
  const usbRoot = await rootOf('usb').catch(() => null);
  const out = [];
  for (const day of (await names(pcRoot)).filter((d) => DAY.test(d)).sort().reverse()) {
    const files = await dayFiles(pcRoot, day);
    if (!files.size) continue;
    const there = usbRoot ? await dayFiles(usbRoot, day) : new Map();
    const times = [...files.keys()].map((b) => takenAt(b).getTime());
    out.push({
      day, photos: files.size, onKey: [...files.keys()].filter((b) => there.has(b)).length,
      first: new Date(Math.min(...times)).toISOString(),
      last: new Date(Math.max(...times)).toISOString(),
    });
  }
  return out;
}

/** Copie des soirées entières sur la clé, sans rien écraser. */
function copyDays(wanted) {
  return usb.enqueue(async () => {
    const root = await rootOf('usb');
    const jobs = [], bases = [];
    for (const day of checkDays(wanted)) {
      for (const [base, f] of await dayFiles(pcRoot, day)) {
        bases.push(base);
        jobs.push(...filesOf(day, f));
      }
    }
    Object.assign(progress, { done: 0, total: jobs.length });
    let copied = 0;
    for (const rel of jobs) {
      const to = path.join(root, rel);
      const there = await fsp.stat(to).catch(() => null);
      if (!there || there.size === 0) {
        await place(to, (tmp) => fsp.copyFile(path.join(pcRoot, rel), tmp));
        copied++;
      }
      progress.done++;
    }
    // Miniatures et états d'impression : accessoires, un échec n'annule rien.
    for (const base of bases) for (const r of [false, true]) {
      const rel = path.join(META, 'thumbs', thumbName(base, r));
      await place(path.join(root, rel), (tmp) => fsp.copyFile(path.join(pcRoot, rel), tmp)).catch(() => {});
    }
    const mine = await readIndex(pcRoot);
    await updateIndex(root, (idx) => { for (const b of bases) if (mine[b]) idx[b] = { ...mine[b], ...idx[b] }; });
    await usb.flush();
    missed.count = 0; missed.error = null;
    return { copied, photos: bases.length };
  });
}

/** Supprime du PC les soirées copiées. Chaque photo est d'abord RELUE sur la
 *  clé : au moindre écart, elle reste sur le PC. */
function deleteDays(wanted) {
  return usb.enqueue(async () => {
    const root = await rootOf('usb');
    let deleted = 0, kept = 0;
    const all = [];
    for (const day of checkDays(wanted)) for (const [base, f] of await dayFiles(pcRoot, day)) all.push([day, base, f]);
    Object.assign(progress, { done: 0, total: all.length });
    for (const [day, base, f] of all) {
      let same = true;
      for (const rel of filesOf(day, f)) {
        const [a, b] = await Promise.all([pcRoot, root].map((r) => fsp.readFile(path.join(r, rel)).catch(() => null)));
        if (!a || !b || !a.equals(b)) { same = false; break; }
      }
      if (same) { await removeFrom('pc', day, base); deleted++; } else kept++;
      progress.done++;
    }
    return { deleted, kept };
  });
}

module.exports = {
  init, list, get, read, resolve, save, remove, setThumbs, setInfo, tidy, averageBytes,
  days, copyDays, deleteDays, missed, progress,
};
