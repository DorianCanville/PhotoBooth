// Clé USB d'export des photos (spéc §7, 2026-12-23).
// Détection par lsblk, montage / éjection par udisksctl (sans mot de passe dans
// la session de la borne ; le bureau du Pi est réglé pour ne rien monter seul).
// Tout est ASYNCHRONE : une clé lente ne doit jamais figer la borne.
const { execFile } = require('child_process');
const fsp = require('fs/promises');
const path = require('path');

const FS_OK = ['vfat', 'exfat', 'ntfs', 'ext4', 'ext3', 'ext2', 'btrfs'];

const run = (cmd, args, timeout = 20000) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, env: { ...process.env, LC_ALL: 'C' } }, (err, out, stderr) =>
    err ? reject(new Error((stderr || err.message).trim())) : resolve(out));
});

// Clé éjectée mais encore branchée : ne pas la remonter avant son retrait.
const ejected = new Set();

/** Plus grande partition lisible du premier disque USB, hors disque système. */
async function detect() {
  const { blockdevices } = JSON.parse(await run('lsblk',
    // NAME est indispensable : sans lui, lsblk rend une liste À PLAT (pas de
    // `children`) et aucune partition n'est trouvée (bug du 2026-12-23).
    ['-J', '-b', '-o', 'NAME,PATH,SERIAL,TRAN,TYPE,LABEL,FSTYPE,MOUNTPOINTS,SIZE,RO,MODEL'], 5000));
  const present = new Set(blockdevices.map((d) => d.path));
  for (const p of ejected) if (!present.has(p)) ejected.delete(p);
  for (const disk of blockdevices) {
    if (disk.tran !== 'usb' || disk.type !== 'disk' || ejected.has(disk.path)) continue;
    const parts = [disk, ...(disk.children || [])];
    const mounts = (p) => (p.mountpoints || []).filter(Boolean);
    if (parts.some((p) => mounts(p).some((m) => m === '/' || m === '[SWAP]' || /^\/(boot|home|usr|var)(\/|$)/.test(m)))) continue;
    const part = parts.filter((p) => FS_OK.includes(p.fstype)).sort((a, b) => Number(b.size) - Number(a.size))[0];
    return {
      // Identité du disque : on ne formate que celui que l'écran a montré.
      id: `${disk.serial || ''}|${disk.size}|${disk.path}`,
      size: Number(disk.size), model: (disk.model || '').trim(),
      mounted: parts.filter((p) => mounts(p).length).map((p) => p.path),
      disk: disk.path, part: part ? part.path : null, mount: part ? mounts(part)[0] || null : null,
      label: (part && part.label) || (disk.model || '').trim() || 'Clé USB',
    };
  }
  return null;
}

/** Clé prête à l'emploi (montée au besoin), ou null. `error` si inutilisable. */
let pending = null;
function key() {
  // Une seule détection / un seul montage à la fois.
  if (!pending) pending = findKey().finally(() => { pending = null; });
  return pending;
}
async function findKey() {
  if (locked) return null;
  let k = await detect();
  if (!k) return null;
  if (!k.part) return { ...k, error: 'format de clé non reconnu (FAT32 ou exFAT conseillé)' };
  if (!k.mount) {
    try {
      await run('udisksctl', ['mount', '-b', k.part, '--no-user-interaction']);
    } catch (e) {
      console.error('[usb] montage impossible :', e.message);
      return { ...k, error: 'clé détectée mais illisible' };
    }
    k = await detect();
    if (!k || !k.mount) return k && { ...k, error: 'clé détectée mais illisible' };
  }
  try {
    await fsp.access(k.mount, fsp.constants.W_OK);
  } catch {
    return { ...k, error: 'clé protégée en écriture' };
  }
  return k;
}

// ── Opérations longues (copie, éjection, formatage) : une à la fois ──────────
let queue = Promise.resolve();
let waiting = 0;
function enqueue(task) {
  waiting++;
  const p = queue.then(task);
  queue = p.catch(() => {}).then(() => { waiting--; });
  return p;
}
// Écritures de photos : elles n'attendent PAS la file (une copie de 300 photos
// bloquerait l'invité), mais éjection et formatage attendent leur fin.
const writes = new Set();
function track(task) {
  const p = task();
  writes.add(p);
  p.catch(() => {}).finally(() => writes.delete(p));
  return p;
}
/** Clé réservée : plus personne n'y écrit (les photos vont sur le PC). */
let locked = false;
async function exclusive(task) {
  locked = true;
  try {
    while (writes.size) await Promise.allSettled([...writes]);
    return await task();
  } finally { locked = false; }
}

/** Clé branchée ? (vrai pendant un formatage ou une éjection : ne rien conclure) */
const present = async () => locked || !!(await detect()) || locked;

/** Vide le cache vers la clé : elle peut être arrachée juste après sans perte. */
async function flush() {
  const k = await detect();
  if (k && k.mount) await run('sync', ['-f', k.mount], 120000);
}

/** Attend les écritures en cours, démonte, puis coupe la clé. */
function eject() {
  return enqueue(() => exclusive(async () => {
    const k = await detect();
    if (!k) return;
    if (k.mount) await run('udisksctl', ['unmount', '-b', k.part, '--no-user-interaction'], 120000);
    ejected.add(k.disk);
    await run('udisksctl', ['power-off', '-b', k.disk, '--no-user-interaction']).catch((e) =>
      console.error('[usb] extinction de la clé (démontée, sans gravité) :', e.message));
  }));
}

// ── Formatage (exFAT, une seule partition) ───────────────────────────────────
const udisks = (dev, method, ...args) => run('gdbus', ['call', '--system', '--timeout', '300',
  '--dest', 'org.freedesktop.UDisks2',
  '--object-path', `/org/freedesktop/UDisks2/block_devices/${path.basename(dev)}`,
  '--method', `org.freedesktop.UDisks2.${method}`, ...args], 310000);

/** EFFACE tout le disque USB `id` (celui affiché à l'écran). */
function format(id) {
  return enqueue(async () => {
    await exclusive(async () => {
      const k = await detect();
      if (!k || k.id !== id) throw new Error('la clé a changé depuis l’affichage');
      // Une partition occupée fait échouer ici, AVANT d'avoir effacé quoi que ce soit.
      for (const p of k.mounted) await run('udisksctl', ['unmount', '-b', p, '--no-user-interaction'], 120000);
      const big = k.size > 2e12; // au-delà de 2 To : table GPT obligatoire
      await udisks(k.disk, 'Block.Format', big ? 'gpt' : 'dos', '{}');
      await udisks(k.disk, 'PartitionTable.CreatePartitionAndFormat', 'uint64 1048576', 'uint64 0',
        big ? 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7' : '0x07', '', '{}', 'exfat', "{'label': <'PHOTOBOOTH'>}");
      await run('udevadm', ['settle', '--timeout=10']).catch(() => {});
    });
    const done = await key(); // remonte la clé
    if (!done || done.error) throw new Error((done && done.error) || 'clé absente après formatage');
  });
}

module.exports = {
  key, present, format, eject, enqueue, track, flush,
  busy: () => waiting > 0 || writes.size > 0,
  idle: () => Promise.allSettled([queue, ...writes]),
};
