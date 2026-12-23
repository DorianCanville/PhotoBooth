import { Component, OnInit, OnDestroy, signal, inject, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { StorageService, PrinterStatus, PhotoDest, PcDay, StorageSpace, StorageStatus } from '../../core/services/storage.service';
import { DecorationService } from '../../core/services/decoration.service';
import { AudioService } from '../../core/services/audio.service';
import { CameraService } from '../../core/services/camera.service';

type AdminTab = 'deco' | 'sound' | 'camera' | 'printer' | 'storage';

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './admin.component.html',
  styleUrl: './admin.component.scss',
})
export class AdminComponent implements OnInit, OnDestroy {
  protected storage = inject(StorageService);
  protected decoService = inject(DecorationService);
  protected camera = inject(CameraService);
  protected audio = inject(AudioService);

  close = output<void>();

  activeTab = signal<AdminTab>('deco');
  readonly tabs: { id: AdminTab; label: string }[] = [
    { id: 'deco', label: 'Affichage et déco' },
    { id: 'sound', label: 'Son' },
    { id: 'camera', label: 'Appareil photo' },
    { id: 'printer', label: 'Imprimante' },
    { id: 'storage', label: 'Stockage' },
  ];

  // ── Imprimante ─────────────────────────────────────────────────────────────
  // Panneau de dépannage ajouté après l'emballement de la file du 2026-09-09
  // (18 travaux empilés, plus aucun moyen de le voir ni de le vider depuis la
  // borne). Voir IMPRESSION-FILE-ATTENTE.md.
  printer = signal<PrinterStatus | null>(null);
  printerBusy = signal(false);
  printerMsg = signal<string | null>(null);
  printerError = signal<string | null>(null);
  private printerWatch?: number;

  // ── Stockage (spéc §7) ────────────────────────────────────────────────────
  disk = signal<StorageStatus | null>(null);
  /** Action en cours : grise les boutons. */
  diskBusy = signal<'copy' | 'delete' | 'eject' | 'format' | null>(null);
  diskMsg = signal<string | null>(null);
  diskError = signal<string | null>(null);
  private diskWatch?: number;
  /** Choix des soirées à copier (null = fermé). */
  days = signal<PcDay[] | null>(null);
  picked = signal<ReadonlySet<string>>(new Set());
  /** Soirées qui viennent d'être copiées : « les supprimer du PC ? ». */
  copiedDays = signal<string[] | null>(null);
  progress = signal<{ done: number; total: number } | null>(null);
  /** Clé dont on demande la confirmation d'effacement (figée à l'ouverture). */
  formatAsk = signal<StorageStatus['key']>(null);
  holding = signal(false);
  private holdTimer?: ReturnType<typeof setTimeout>;
  readonly dests: { id: PhotoDest; label: string; hint: string }[] = [
    { id: 'pc', label: 'PC', hint: 'Dossier sur le Bureau' },
    { id: 'usb', label: 'Clé USB', hint: 'Rien sur le PC' },
    { id: 'both', label: 'Les deux', hint: 'Galerie lue sur le PC' },
  ];

  /** Déco dont la suppression attend une confirmation (2e appui). */
  confirmDelete = signal<string | null>(null);
  decoBusy = signal(false);
  /** Images proposées à l'ajout (null = fermé). */
  picks = signal<{ name: string; url?: string; size?: string }[] | null>(null);
  private pickRun = 0;
  decoError = signal(false);

  /** Aperçu en direct plein écran (« cover ») ; non = carte exacte (spéc §1.1). */
  previewFull = signal(true);

  // Appareil photo (onglet « Appareil photo »).
  cameraBusy = signal(false);
  testMsg = signal<string | null>(null);
  testUrl = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const s = await this.storage.getSettings();
    this.previewFull.set(s['previewFullScreen'] !== false);
    await this.decoService.loadFromStorage();
    void this.refreshPrinter();
    this.printerWatch = window.setInterval(() => void this.refreshPrinter(), 5000);
    void this.refreshCamera();
    // Clé branchée / retirée pendant que l'onglet est affiché.
    this.diskWatch = window.setInterval(() => {
      if (this.activeTab() === 'storage' && !this.diskBusy() && !this.formatAsk() && !this.days()) void this.refreshDisk();
    }, 3000);
  }

  ngOnDestroy(): void {
    if (this.printerWatch !== undefined) clearInterval(this.printerWatch);
    clearInterval(this.diskWatch);
    clearTimeout(this.holdTimer);
    this.closePicker();
    if (this.testUrl()) URL.revokeObjectURL(this.testUrl()!);
  }

  // ── Stockage ──────────────────────────────────────────────────────────────
  async refreshDisk(): Promise<void> {
    try {
      const next = await this.storage.storageStatus();
      // Clé rebranchée : « Tu peux retirer la clé » n'a plus lieu d'être.
      if (next.key && this.disk() && !this.disk()!.key) this.diskMsg.set(null);
      this.disk.set(next);
    } catch (e) {
      console.error('[Admin] état du stockage :', e);
      this.disk.set(null);
    }
  }

  async setDest(photoDest: PhotoDest): Promise<void> {
    await this.storage.saveSettings({ photoDest });
    await this.refreshDisk();
  }

  // ── PC → clé, soirée par soirée ───────────────────────────────────────────
  async askCopy(): Promise<void> {
    this.diskMsg.set(null);
    this.diskError.set(null);
    this.copiedDays.set(null);
    const days = await this.storage.pcDays();
    if (!days.length) { this.diskMsg.set('Aucune photo sur le PC.'); return; }
    // Présélection : ce qui n'est pas encore entièrement sur la clé.
    this.picked.set(new Set(days.filter(d => d.onKey < d.photos).map(d => d.day)));
    this.days.set(days);
  }

  toggleDay(day: string): void {
    this.picked.update(s => {
      const n = new Set(s);
      if (!n.delete(day)) n.add(day);
      return n;
    });
  }

  copyPicked(): Promise<void> {
    const days = [...this.picked()];
    this.days.set(null);
    return this.diskAction('copy', 'Copie interrompue', async () => {
      const { photos } = await this.storage.copyDays(days);
      this.copiedDays.set(days);
      return `Copie terminée : ${photos} photo(s) sur la clé.`;
    });
  }

  deleteCopied(): Promise<void> {
    const days = this.copiedDays() ?? [];
    this.copiedDays.set(null);
    return this.diskAction('delete', 'Suppression interrompue', async () => {
      const { deleted, kept } = await this.storage.deleteDays(days);
      return `${deleted} photo(s) supprimée(s) du PC.`
        + (kept ? ` ${kept} gardée(s) : différente(s) ou absente(s) sur la clé.` : '');
    });
  }

  ejectKey(): Promise<void> {
    return this.diskAction('eject', "La clé n'a pas pu être éjectée", async () => {
      await this.storage.ejectKey();
      return 'Tu peux retirer la clé.';
    });
  }

  askFormat(): void {
    this.diskMsg.set(null);
    this.diskError.set(null);
    this.formatAsk.set(this.disk()?.key ?? null);
  }

  /** Bouton rouge à MAINTENIR 2 s (réglages accessibles à tous). */
  holdFormat(): void {
    clearTimeout(this.holdTimer);
    this.holding.set(true);
    this.holdTimer = setTimeout(() => {
      this.holding.set(false);
      const k = this.formatAsk();
      this.formatAsk.set(null);
      if (k) void this.diskAction('format', "La clé n'a pas pu être formatée", async () => {
        await this.storage.formatKey(k.id);
        return 'Clé formatée, prête à servir.';
      });
    }, 2000);
  }

  releaseFormat(): void {
    clearTimeout(this.holdTimer);
    this.holding.set(false);
  }

  private async diskAction(kind: 'copy' | 'delete' | 'eject' | 'format', failure: string, action: () => Promise<string>): Promise<void> {
    this.diskBusy.set(kind);
    this.diskMsg.set(null);
    this.diskError.set(null);
    this.progress.set(null);
    const follow = kind === 'copy' || kind === 'delete'
      ? window.setInterval(async () => this.progress.set(await this.storage.storageProgress()), 400) : undefined;
    try {
      this.diskMsg.set(await action());
    } catch (e) {
      console.error(`[Admin] ${failure} :`, e);
      this.diskError.set(`${failure}. ${kind === 'copy' || kind === 'delete' ? "Vérifie qu'elle est bien branchée et qu'il reste de la place." : "Vérifie qu'elle est bien branchée et qu'aucune fenêtre ne l'utilise."}`);
    } finally {
      clearInterval(follow);
      this.diskBusy.set(null);
      await this.refreshDisk();
    }
  }

  gb(bytes: number): string {
    return (bytes / 1e9).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' Go';
  }
  usedPct(s: Partial<StorageSpace>): number {
    return s.total ? 100 * (1 - (s.free ?? 0) / s.total) : 0;
  }

  // ── Appareil photo ────────────────────────────────────────────────────────
  async refreshCamera(): Promise<void> {
    await this.camera.refreshStatus();
  }

  /** Quitte l'aperçu USB de secours et retente le boîtier HDMI. */
  async backToHdmi(): Promise<void> {
    this.cameraBusy.set(true);
    try {
      await this.camera.useSource('hdmi');
    } finally {
      this.cameraBusy.set(false);
    }
  }

  /** Déclenche une vraie photo (sans l'enregistrer) pour vérifier la chaîne. */
  async testShot(): Promise<void> {
    this.cameraBusy.set(true);
    this.testMsg.set(null);
    try {
      const r = await this.camera.testCapture();
      if (this.testUrl()) URL.revokeObjectURL(this.testUrl()!);
      this.testUrl.set(r.url);
      this.testMsg.set(r.ok
        ? `Photo reçue en ${(r.ms / 1000).toFixed(1)} s (${r.width}×${r.height}).`
        : `Échec : ${r.error?.message} — ${r.error?.hint}`);
    } finally {
      this.cameraBusy.set(false);
      await this.refreshCamera();
    }
  }

  async refreshPrinter(): Promise<void> {
    try {
      this.printer.set(await this.storage.printerStatus());
    } catch (e) {
      this.printer.set(null);
      this.printerError.set(e instanceof Error ? e.message : String(e));
    }
  }

  /** Vide la file : annule tous les travaux en attente pour cette imprimante. */
  async cancelAllPrints(): Promise<void> {
    this.printerBusy.set(true);
    this.printerMsg.set(null);
    this.printerError.set(null);
    try {
      const r = await this.storage.cancelAllPrints();
      this.printerMsg.set(
        r.cancelled === 0 ? 'La file était déjà vide.' : `${r.cancelled} tirage(s) annulé(s).`
      );
    } catch (e) {
      this.printerError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.printerBusy.set(false);
      await this.refreshPrinter();
    }
  }

  /** Réactive une file arrêtée par CUPS après une erreur d'imprimante. */
  async resetPrinter(): Promise<void> {
    this.printerBusy.set(true);
    this.printerMsg.set(null);
    this.printerError.set(null);
    try {
      this.printer.set(await this.storage.resetPrinter());
      this.printerMsg.set('Imprimante réactivée.');
    } catch (e) {
      this.printerError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.printerBusy.set(false);
    }
  }

  /** Âge d'un travail, en minutes, pour l'affichage. */
  jobAgeMin(ageMs: number | null): string {
    if (ageMs === null) return '?';
    return String(Math.floor(ageMs / 60000));
  }

  selectTab(t: AdminTab): void {
    this.activeTab.set(t);
    this.confirmDelete.set(null);
    this.diskMsg.set(null);
    this.diskError.set(null);
    this.releaseFormat();
    this.formatAsk.set(null);
    this.days.set(null);
    this.copiedDays.set(null);
    this.closePicker();
    if (t === 'storage') void this.refreshDisk();
  }

  /** Appliqué et enregistré immédiatement (spéc §9). */
  async setPreviewFull(full: boolean): Promise<void> {
    this.previewFull.set(full);
    this.camera.fullScreenPreview.set(full);
    await this.storage.saveSettings({ previewFullScreen: full });
  }

  // ── Son (spéc §4bis) ──────────────────────────────────────────────────────
  setVolume(which: 'countdown' | 'shutter', value: string): void {
    (which === 'countdown' ? this.audio.countdownVolume : this.audio.shutterVolume).set(Number(value));
  }

  /** Curseur relâché : on enregistre et on fait entendre le nouveau niveau. */
  async saveVolume(which: 'countdown' | 'shutter'): Promise<void> {
    if (which === 'countdown') this.audio.countdownBeep(3);
    else this.audio.shutterClick();
    await this.storage.saveSettings({
      volumeCountdown: this.audio.countdownVolume(),
      volumeShutter: this.audio.shutterVolume(),
    });
  }

  /** « Éditer » : retour à l'aperçu, cette seule déco modifiable (spéc §6). */
  editDeco(id: string): void {
    this.decoService.startEdit(id);
    this.close.emit();
  }

  async deleteDeco(id: string): Promise<void> {
    if (this.confirmDelete() !== id) { this.confirmDelete.set(id); return; }
    this.confirmDelete.set(null);
    await this.decoService.removeOfficial(id);
  }

  /** Ajout d'une image officielle (centrée, à placer ensuite avec « Éditer »). */
  // ── Choix d'une image (spéc §6) : vignettes du dossier des décos, dans la
  // borne. La boîte du système passait derrière elle sur un appui long.
  async openPicker(): Promise<void> {
    this.decoError.set(false);
    this.closePicker();
    const run = this.pickRun;
    let names: string[];
    try { names = await this.storage.listDecos(); } catch (e) {
      console.error('[Admin] dossier des décos :', e);
      names = [];
    }
    if (run !== this.pickRun) return;
    this.picks.set(names.map(name => ({ name })));
    // Une par une : un PNG 4000 × 2667 décodé pèse ~43 Mo.
    for (const name of names) {
      const v = await this.thumbOf(name).catch(() => ({ size: 'illisible' as string, url: undefined }));
      if (run !== this.pickRun) { if (v.url) URL.revokeObjectURL(v.url); return; }
      this.picks.update(l => l && l.map(p => (p.name === name ? { ...p, ...v } : p)));
    }
  }

  private async thumbOf(name: string): Promise<{ url: string; size?: string }> {
    const blob = await this.storage.readDeco(name);
    if (blob.type === 'image/svg+xml') return { url: URL.createObjectURL(blob) };
    const full = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = Math.max(1, Math.round((480 * full.height) / full.width));
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, 0, 0, c.width, c.height);
    const size = `${full.width} × ${full.height}`;
    full.close();
    const small = await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'));
    if (!small) throw new Error('vignette impossible');
    return { url: URL.createObjectURL(small), size };
  }

  closePicker(): void {
    this.pickRun++;
    for (const p of this.picks() ?? []) if (p.url) URL.revokeObjectURL(p.url);
    this.picks.set(null);
  }

  /** `name` : image du dossier ; sans nom : « Autre dossier… » (boîte système). */
  async addDeco(name?: string): Promise<void> {
    if (this.decoBusy()) return;
    this.decoBusy.set(true);
    this.decoError.set(false);
    try {
      const url = name ? await this.dataUrl(await this.storage.readDeco(name)) : await this.storage.pickDeco();
      if (url) {
        await this.decoService.addOfficialImage(url);
        this.closePicker();
      }
    } catch (e) {
      console.error('[Admin] ajout de déco échoué :', e);
      this.decoError.set(true);
    } finally {
      this.decoBusy.set(false);
    }
  }

  private dataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }
}
