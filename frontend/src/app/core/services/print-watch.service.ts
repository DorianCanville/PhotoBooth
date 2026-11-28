import { Injectable, inject, signal } from '@angular/core';
import { StorageService, PrinterStatus } from './storage.service';

/**
 * Surveille la file d'impression après l'envoi d'un job : interroge
 * `/api/print/status` toutes les 2 s (max ~60 s) et publie un message clair si
 * l'imprimante est arrêtée ou si des jobs s'empilent. S'arrête dès que le job
 * a quitté la file.
 */
@Injectable({ providedIn: 'root' })
export class PrintWatchService {
  private storage = inject(StorageService);

  /** Message d'alerte à afficher (null = tout va bien). */
  alert = signal<string | null>(null);
  private gen = 0;

  async watch(jobId?: string): Promise<void> {
    const my = ++this.gen;
    this.alert.set(null);
    for (let i = 0; i < 30 && my === this.gen; i++) {
      await new Promise(r => setTimeout(r, 2000));
      if (my !== this.gen) return;
      let st: PrinterStatus;
      try { st = await this.storage.getPrintStatus(); } catch { continue; }
      const msg = this.describe(st);
      this.alert.set(msg);
      const inQueue = jobId ? st.jobs.some(j => j.id === jobId) : st.jobs.length > 0;
      if (!inQueue && st.state !== 'stopped') return; // job terminé
    }
  }

  clear(): void { this.gen++; this.alert.set(null); }

  private describe(st: PrinterStatus): string | null {
    if (st.state === 'stopped' || !st.accepting) {
      const why = st.reason ? ` : ${st.reason}` : '';
      return `Imprimante arrêtée${why} — vérifie papier/cartouche, puis débloque la file (admin).`;
    }
    if (st.jobs.length > 1) {
      return `${st.jobs.length} impressions en attente — vérifie l'imprimante (papier, cartouche).`;
    }
    return null;
  }
}
