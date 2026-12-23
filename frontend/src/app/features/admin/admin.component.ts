import { Component, OnInit, OnDestroy, signal, inject, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { StorageService, PrinterStatus } from '../../core/services/storage.service';
import { DecorationService } from '../../core/services/decoration.service';
import { CameraService } from '../../core/services/camera.service';

type AdminTab = 'settings' | 'deco' | 'camera' | 'printer';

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

  close = output<void>();

  activeTab = signal<AdminTab>('settings');
  readonly tabs: { id: AdminTab; label: string }[] = [
    { id: 'settings', label: 'Affichage' },
    { id: 'deco', label: 'Décoration' },
    { id: 'camera', label: 'Appareil photo' },
    { id: 'printer', label: 'Imprimante' },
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

  /** Déco dont la suppression attend une confirmation (2e appui). */
  confirmDelete = signal<string | null>(null);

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
  }

  ngOnDestroy(): void {
    if (this.printerWatch !== undefined) clearInterval(this.printerWatch);
    if (this.testUrl()) URL.revokeObjectURL(this.testUrl()!);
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
  }

  /** Appliqué et enregistré immédiatement (spéc §9). */
  async setPreviewFull(full: boolean): Promise<void> {
    this.previewFull.set(full);
    this.camera.fullScreenPreview.set(full);
    await this.storage.saveSettings({ previewFullScreen: full });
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

  /** Ajout d'une image officielle (centrée, à placer ensuite sur l'aperçu). */
  onDecoFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => void this.decoService.addOfficialImage(reader.result as string);
    reader.readAsDataURL(file);
    input.value = ''; // permet de réimporter le même fichier
  }
}
