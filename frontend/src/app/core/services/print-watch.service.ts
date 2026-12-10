import { Injectable, inject, signal } from '@angular/core';
import { StorageService, PrinterStatus } from './storage.service';

/**
 * Surveille la file d'impression après l'envoi d'un travail : interroge
 * `printerStatus()` (electron/printer.js) toutes les 2 s (max ~60 s) et publie
 * un message clair si l'imprimante est bloquée ou si des travaux s'empilent.
 * S'arrête dès que le travail a quitté la file.
 */
@Injectable({ providedIn: 'root' })
export class PrintWatchService {
  private storage = inject(StorageService);

  /** Message d'alerte à afficher (null = tout va bien). */
  alert = signal<string | null>(null);
  private gen = 0;

  async watch(jobId?: string | null): Promise<void> {
    const my = ++this.gen;
    this.alert.set(null);
    for (let i = 0; i < 30 && my === this.gen; i++) {
      await new Promise(r => setTimeout(r, 2000));
      if (my !== this.gen) return;
      let st: PrinterStatus;
      try { st = await this.storage.printerStatus(); } catch { continue; }
      this.alert.set(this.describe(st));
      const inQueue = jobId ? st.jobs.some(j => j.id === jobId) : st.jobs.length > 0;
      if (!inQueue && !st.blocked) return; // travail sorti
    }
  }

  clear(): void { this.gen++; this.alert.set(null); }

  private describe(st: PrinterStatus): string | null {
    if (st.blocked) {
      return `${st.blocked} — vérifie papier/cartouche, puis débloque la file (admin).`;
    }
    if (st.jobs.length > 1) {
      return `${st.jobs.length} impressions en attente — vérifie l'imprimante (papier, cartouche).`;
    }
    return null;
  }
}
