import * as fs from 'fs';
import { META_FILE } from './config';

// Stockage JSON partagé (metadata.json, settings.json) — spéc §1.4 « persistance
// fiable » :
//  - écriture ATOMIQUE : on écrit `<fichier>.tmp` puis `renameSync` (un crash ou
//    une coupure de courant en plein écrit ne peut plus tronquer le fichier) ;
//  - lecture SÛRE : si le fichier existe mais est illisible/corrompu, on ne
//    renvoie PAS silencieusement une valeur vide (qui serait ensuite écrasée par
//    la prochaine écriture) : on en garde d'abord une copie `.corrupt-<horodatage>`.

export function readJson<T>(file: string, fallback: T): T {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    // Fichier absent = situation normale au premier lancement.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    console.error(`[jsonStore] lecture impossible de ${file} :`, e);
    throw e; // erreur d'E/S réelle : ne jamais masquer (évite d'écraser de bonnes données)
  }
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    const backup = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.copyFileSync(file, backup);
      console.error(`[jsonStore] ${file} corrompu (${(e as Error).message}) — copie conservée : ${backup}`);
    } catch (ce) {
      console.error(`[jsonStore] ${file} corrompu ET copie de sauvegarde impossible :`, ce);
    }
    return fallback;
  }
}

/** Écriture atomique d'un fichier (tmp + rename, même dossier donc même volume). */
export function writeFileAtomic(file: string, data: string | Buffer): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function writeJsonAtomic(file: string, data: unknown): void {
  writeFileAtomic(file, JSON.stringify(data, null, 2));
}

// ── Métadonnées photos (lues/écrites par photos.ts ET print.ts) ──────────────
export interface PhotoMeta {
  id: string;
  filename: string;
  filenameRaw?: string;
  filenameThumb?: string;
  createdAt: string;
  printed: boolean;
}

export function readMeta(): PhotoMeta[] {
  const v = readJson<unknown>(META_FILE, []);
  return Array.isArray(v) ? (v as PhotoMeta[]) : [];
}

export function writeMeta(meta: PhotoMeta[]): void {
  writeJsonAtomic(META_FILE, meta);
}
