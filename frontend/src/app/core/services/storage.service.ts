import { Injectable, inject, signal } from '@angular/core';
import { CompositingService, type ComposedPhoto } from './compositing.service';

export interface Photo {
  id: string;
  filename: string;
  /** Version sans déco. Absente s'il n'existe qu'une version (photo prise sans
   *  déco, photomaton) : pas de bascule en galerie. */
  filenameRaw?: string;
  /** Miniature 3:2 ~480 px de la version décorée (absente sur les anciennes photos). */
  filenameThumb?: string;
  /** Miniature 3:2 ~480 px de la version brute (absente sur les anciennes photos). */
  filenameThumbRaw?: string;
  createdAt: string;
  /** Vrai seulement quand le tirage est RÉELLEMENT sorti (voir printer.js). */
  printed: boolean;
  printedAt?: string;
  /** Dernier travail CUPS soumis pour cette photo. */
  printJobId?: string | null;
  /** 'queued' = en file, 'done' = sortie, 'failed' = annulé / abandonné. */
  printStatus?: 'queued' | 'done' | 'failed';
  /** Photomaton : le fichier est déjà une page d'impression (spéc §1.1).
   *  Absent sur les photos antérieures au 2026-12-21. */
  page?: boolean;
}

/** Un travail présent dans la file CUPS. */
export interface PrintJob {
  id: string;
  user: string;
  size: number;
  submitted: string;
  /** Âge du travail en ms (null si la date n'a pas pu être lue). */
  ageMs: number | null;
}

/** État de l'imprimante et de sa file — voir electron/printer.js. */
export interface PrinterStatus {
  printer: string;
  known: boolean;
  enabled: boolean;
  accepting: boolean;
  printing: boolean;
  raw: string;
  jobs: PrintJob[];
  /** Tirages envoyés par la borne et pas encore sortis. */
  tracked: { id: string; photoId: string; variant: string }[];
  queued: number;
  stalled: number;
  oldestJobAgeMs: number;
  maxQueued: number;
  /** Message explicite si rien ne peut sortir ; `null` si tout va bien. */
  blocked: string | null;
}

/** Retour de `print` : le travail est ACCEPTÉ, pas encore sorti. */
export interface PrintSubmission {
  ok: boolean;
  jobId?: string | null;
  /** Vrai quand la même photo était déjà en file : aucun travail ajouté. */
  duplicate?: boolean;
  queued?: number;
  jobInfo?: string;
}

/** Erreur appareil traduite (SPECIFICATION.md §12.5). */
export interface CameraError {
  code: string;
  message: string;
  hint: string;
  /** Sortie brute de gphoto2 (affichée en admin). */
  raw?: string;
}

/** État de l'appareil photo Canon (electron/camera.js). */
export interface CameraStatus {
  connected: boolean;
  model: string | null;
  port: string | null;
  live: boolean;
  /** Source de l'aperçu : boîtier HDMI (normal) ou live view USB (secours). */
  source: CameraSource;
  lastError: CameraError | null;
}

export type CameraSource = 'hdmi' | 'usb';

/** Flux live view ouvert par le processus principal. */
export interface CameraStreamInfo {
  url: string;
  model: string | null;
  source: CameraSource;
}

/** Résultat d'un déclenchement. */
export type CameraCaptureResult =
  | { ok: true; jpeg: Uint8Array; ms: number }
  | { ok: false; error: CameraError };

/** Où les photos sont écrites ET lues ('both' : lues sur le PC) — spéc §7. */
export type PhotoDest = 'pc' | 'usb' | 'both';
export interface StorageSpace {
  free: number;
  total: number;
  /** Estimation d'après le poids des dernières photos ; null si aucune. */
  photosLeft: number | null;
}
export interface StorageStatus {
  dest: PhotoDest;
  pc: StorageSpace;
  /** null = pas de clé ; `error` = clé inutilisable (pas de place connue). */
  key: ({ id: string; label: string; model: string; size: number; error: string | null } & Partial<StorageSpace>) | null;
  /** Photos qui n'ont pas pu être écrites sur la clé. */
  missed: number;
  error: string | null;
}
/** Une soirée (de midi à midi) présente sur le PC. */
export interface PcDay {
  day: string;
  photos: number;
  /** Photos déjà présentes sur la clé. */
  onKey: number;
  /** Heures de la première et de la dernière photo. */
  first: string;
  last: string;
}

/**
 * API exposée par le preload Electron (`window.photobooth`). C'est la seule
 * voie d'accès aux données : le backend Express a été supprimé le 2026-09-06,
 * toute la logique vit dans le processus principal (electron/main.js).
 */
interface PhotoboothBridge {
  isElectron: true;
  getPhotos(): Promise<Photo[]>;
  savePhoto(parts: { deco: Uint8Array; raw: Uint8Array; thumb: Uint8Array; thumbRaw: Uint8Array; extras?: Uint8Array[]; page?: boolean }): Promise<Photo>;
  readPhotoFile(filename: string): Promise<Uint8Array>;
  setThumbs(id: string, parts: { thumb?: Uint8Array; thumbRaw?: Uint8Array }): Promise<Photo | null>;
  deletePhoto(id: string): Promise<boolean>;
  getSettings(): Promise<Record<string, unknown>>;
  saveSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  pickDeco(): Promise<string | null>;
  listDecos(): Promise<string[]>;
  readDeco(name: string): Promise<{ mime: string; bytes: Uint8Array }>;
  storageStatus(): Promise<StorageStatus>;
  pcDays(): Promise<PcDay[]>;
  copyDays(days: string[]): Promise<{ copied: number; photos: number }>;
  deleteDays(days: string[]): Promise<{ deleted: number; kept: number }>;
  storageProgress(): Promise<{ done: number; total: number }>;
  ejectKey(): Promise<void>;
  formatKey(id: string): Promise<void>;
  onKeyLost(cb: () => void): void;
  print(photoId: string, variant: 'deco' | 'raw', page?: Uint8Array): Promise<PrintSubmission>;
  printerStatus(): Promise<PrinterStatus>;
  printerCancelAll(): Promise<{ cancelled: number; jobs: string[] }>;
  printerReset(): Promise<PrinterStatus>;
  photoUrl(filename: string): string;
  // Appareil Canon piloté par le processus principal (camera.js).
  cameraStatus(): Promise<CameraStatus>;
  cameraStart(source?: CameraSource): Promise<CameraStreamInfo>;
  cameraStop(): Promise<boolean>;
  cameraCapture(): Promise<CameraCaptureResult>;
}
declare global {
  interface Window { photobooth?: PhotoboothBridge; }
}

async function blobBytes(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

/**
 * Accès aux photos, réglages et impression, via l'IPC du processus principal.
 *
 * L'application ne tourne que comme app de bureau (lancée par electron/run.sh) :
 * hors de ce contexte le pont est absent et les appels échouent explicitement,
 * plutôt que de retomber silencieusement sur une API HTTP qui n'existe plus.
 */
@Injectable({ providedIn: 'root' })
export class StorageService {
  private readonly compositing = inject(CompositingService);
  /** Incrémenté quand la clé est débranchée et que le stockage repasse sur le PC. */
  readonly keyLost = signal(0);

  constructor() {
    window.photobooth?.onKeyLost(() => this.keyLost.update(n => n + 1));
  }

  private get bridge(): PhotoboothBridge {
    const b = typeof window !== 'undefined' ? window.photobooth : undefined;
    if (!b) {
      throw new Error(
        "Pont Electron absent : la borne doit être lancée via electron/run.sh"
      );
    }
    return b;
  }

  getPhotos(): Promise<Photo[]> {
    return this.bridge.getPhotos();
  }

  /**
   * Enregistre une prise : JPEG binaires (décorée, brute, miniature), sans
   * base64 — l'IPC transfère les Uint8Array tels quels (clonage structuré).
   */
  async savePhoto(photo: ComposedPhoto): Promise<Photo> {
    const [deco, raw, thumb, thumbRaw, extras] = await Promise.all([
      blobBytes(photo.deco), blobBytes(photo.raw), blobBytes(photo.thumb), blobBytes(photo.thumbRaw),
      Promise.all((photo.extras ?? []).map(blobBytes)),
    ]);
    return this.bridge.savePhoto({
      deco, raw, thumb, thumbRaw, extras: extras.length ? extras : undefined, page: photo.page || undefined,
    });
  }

  /** Octets d'un fichier photo (sert à générer les miniatures manquantes). */
  readPhotoFile(filename: string): Promise<Uint8Array> {
    return this.bridge.readPhotoFile(filename);
  }

  /** Ajoute après coup les miniatures d'une photo qui n'en avait pas. */
  async setThumbs(id: string, parts: { thumb?: Blob; thumbRaw?: Blob }): Promise<Photo | null> {
    return this.bridge.setThumbs(id, {
      thumb: parts.thumb ? await blobBytes(parts.thumb) : undefined,
      thumbRaw: parts.thumbRaw ? await blobBytes(parts.thumbRaw) : undefined,
    });
  }

  async deletePhoto(id: string): Promise<void> {
    await this.bridge.deletePhoto(id);
  }

  getPhotoUrl(filename: string): string {
    return this.bridge.photoUrl(filename);
  }

  getSettings(): Promise<Record<string, unknown>> {
    return this.bridge.getSettings();
  }

  saveSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.bridge.saveSettings(patch);
  }

  /** Image choisie dans « Décos PhotoBooth » (data URL), null si annulé. */
  pickDeco(): Promise<string | null> {
    return this.bridge.pickDeco();
  }
  /** Noms des images de « Décos PhotoBooth » (Bureau). */
  listDecos(): Promise<string[]> { return this.bridge.listDecos(); }
  async readDeco(name: string): Promise<Blob> {
    const { mime, bytes } = await this.bridge.readDeco(name);
    return new Blob([bytes as BlobPart], { type: mime });
  }

  storageStatus(): Promise<StorageStatus> { return this.bridge.storageStatus(); }
  pcDays(): Promise<PcDay[]> { return this.bridge.pcDays(); }
  copyDays(days: string[]): Promise<{ copied: number; photos: number }> { return this.bridge.copyDays(days); }
  /** Supprime du PC, photo par photo, ce qui est identique sur la clé. */
  deleteDays(days: string[]): Promise<{ deleted: number; kept: number }> { return this.bridge.deleteDays(days); }
  storageProgress(): Promise<{ done: number; total: number }> { return this.bridge.storageProgress(); }
  ejectKey(): Promise<void> { return this.bridge.ejectKey(); }
  /** EFFACE le disque USB `id` (StorageStatus.key.id) et le recrée en exFAT. */
  formatKey(id: string): Promise<void> { return this.bridge.formatKey(id); }

  /**
   * Envoie un tirage. Résout dès que CUPS a ACCEPTÉ le travail : la photo n'est
   * pas encore sortie, ne pas afficher « imprimée » sur ce retour. Rejette avec
   * un message lisible si l'imprimante est bloquée, arrêtée ou saturée.
   */
  async print(photo: Photo, variant: 'deco' | 'raw' = 'deco'): Promise<PrintSubmission> {
    // Page d'impression recentrée sur la zone visible de la carte (spéc §1.1) :
    // composée ici (canvas), le processus principal l'écrit dans un fichier
    // temporaire pour CUPS. `null` = photomaton, déjà une page → fichier tel quel.
    const filename = variant === 'raw' && photo.filenameRaw ? photo.filenameRaw : photo.filename;
    const bytes = await this.bridge.readPhotoFile(filename);
    const page = await this.compositing.printPage(bytes, photo.page);
    return this.bridge.print(photo.id, variant, page ?? undefined);
  }

  /** État de l'imprimante et de sa file d'attente. */
  printerStatus(): Promise<PrinterStatus> {
    return this.bridge.printerStatus();
  }

  /** Vide la file d'attente (dépannage admin). */
  cancelAllPrints(): Promise<{ cancelled: number; jobs: string[] }> {
    return this.bridge.printerCancelAll();
  }

  /** Réactive une file arrêtée par CUPS (dépannage admin). */
  resetPrinter(): Promise<PrinterStatus> {
    return this.bridge.printerReset();
  }
}
