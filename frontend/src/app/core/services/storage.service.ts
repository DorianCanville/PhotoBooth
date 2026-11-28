import { Injectable } from '@angular/core';

export interface Photo {
  id: string;
  filename: string;
  filenameRaw?: string;
  createdAt: string;
  /** Vrai seulement quand le tirage est RÉELLEMENT sorti (voir printer.js). */
  printed: boolean;
  printedAt?: string;
  /** Dernier travail CUPS soumis pour cette photo. */
  printJobId?: string | null;
  /** 'queued' = en file, 'done' = sortie, 'failed' = annulé / abandonné. */
  printStatus?: 'queued' | 'done' | 'failed';
  // Côté client uniquement (dataUrls de la session, avant persistance).
  dataUrl?: string;
  dataUrlRaw?: string;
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

/** Décrit le flux caméra ouvert par le processus principal. */
export interface CameraStreamInfo {
  lens: string;
  index: number;
  sensor?: string;
  width: number;
  height: number;
  url: string;
  /** Zone mesurée par l'autofocus, en fractions du cadre : [x, y, w, h].
   *  `null` quand la mise au point est fixe (`LENS_POSITION`). */
  afWindow?: number[] | null;
  /** Position de mise au point fixe, en dioptries, si elle est forcée. */
  lensPosition?: string | null;
  /** Réglages appliqués au flux, pour le panneau de diagnostic. */
  settings?: { fps: number; quality: number; denoise: string; tuning: string };
}

/**
 * API exposée par le preload Electron (`window.photobooth`). C'est la seule
 * voie d'accès aux données : le backend Express a été supprimé le 2026-09-06,
 * toute la logique vit dans le processus principal (electron/main.js).
 */
interface PhotoboothBridge {
  isElectron: true;
  getPhotos(): Promise<Photo[]>;
  savePhoto(dataUrl: string, dataUrlRaw?: string): Promise<Photo>;
  deletePhoto(id: string): Promise<boolean>;
  getSettings(): Promise<Record<string, unknown>>;
  saveSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  print(photoId: string, variant: 'deco' | 'raw'): Promise<PrintSubmission>;
  printerStatus(): Promise<PrinterStatus>;
  printerCancelAll(): Promise<{ cancelled: number; jobs: string[] }>;
  printerReset(): Promise<PrinterStatus>;
  photoUrl(filename: string): string;
  // Caméra pilotée par le processus principal (voir electron/camera.js).
  cameraLenses(): Promise<string[]>;
  cameraStart(lens: string): Promise<CameraStreamInfo>;
  cameraStop(): Promise<boolean>;
}
declare global {
  interface Window { photobooth?: PhotoboothBridge; }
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

  savePhoto(dataUrl: string, dataUrlRaw: string | undefined): Promise<Photo> {
    return this.bridge.savePhoto(dataUrl, dataUrlRaw);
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

  /**
   * Envoie un tirage. Résout dès que CUPS a ACCEPTÉ le travail : la photo n'est
   * pas encore sortie, ne pas afficher « imprimée » sur ce retour. Rejette avec
   * un message lisible si l'imprimante est bloquée, arrêtée ou saturée.
   */
  print(photoId: string, variant: 'deco' | 'raw' = 'deco'): Promise<PrintSubmission> {
    return this.bridge.print(photoId, variant);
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
