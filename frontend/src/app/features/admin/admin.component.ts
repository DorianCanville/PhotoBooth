import { Component, OnInit, OnDestroy, signal, inject, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { StorageService, PrinterStatus } from '../../core/services/storage.service';
import { ThemeService } from '../../core/services/theme.service';
import { DecorationService } from '../../core/services/decoration.service';
import { CameraService } from '../../core/services/camera.service';

type AdminTab = 'settings' | 'stickers' | 'printer';

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './admin.component.html',
  styleUrl: './admin.component.scss',
})
export class AdminComponent implements OnInit, OnDestroy {
  protected storage = inject(StorageService);
  protected theme = inject(ThemeService);
  protected decoService = inject(DecorationService);
  private camera = inject(CameraService);

  close = output<void>();

  pinPhase = signal<'enter' | 'unlocked'>('enter');
  pinInput = signal('');
  pinError = signal(false);
  adminPin = '1234';

  activeTab = signal<AdminTab>('settings');
  tabs: AdminTab[] = ['settings', 'stickers', 'printer'];

  // ── Imprimante ─────────────────────────────────────────────────────────────
  // Panneau de dépannage ajouté après l'emballement de la file du 2026-09-09
  // (18 travaux empilés, plus aucun moyen de le voir ni de le vider depuis la
  // borne). Voir IMPRESSION-FILE-ATTENTE.md.
  printer = signal<PrinterStatus | null>(null);
  printerBusy = signal(false);
  printerMsg = signal<string | null>(null);
  printerError = signal<string | null>(null);
  private printerWatch?: number;

  // Plein écran (réservé à l'admin). Reflète l'état réel du document.
  isFullscreen = signal(!!document.fullscreenElement);
  private onFsChange = () => this.isFullscreen.set(!!document.fullscreenElement);

  // Settings
  accentColor = signal('#d4a574');
  buttonSize = signal(1);
  // Rotation par objectif (0 ou 180°) — corrige les caméras montées à l'envers.
  lensNormalRot = signal(180);
  lensWideRot = signal(0);

  async ngOnInit(): Promise<void> {
    const s = await this.storage.getSettings();
    this.adminPin = (s['adminPin'] as string) || '1234';
    this.accentColor.set((s['accentOverride'] as string) || '#d4a574');
    this.buttonSize.set((s['buttonSize'] as number) || 1);
    const lr = (s['lensRotation'] as Record<string, number>) || {};
    this.lensNormalRot.set(lr['normal'] ?? 180);
    this.lensWideRot.set(lr['wide'] ?? 0);
    await this.decoService.loadFromStorage();
    document.addEventListener('fullscreenchange', this.onFsChange);
    void this.refreshPrinter();
    this.printerWatch = window.setInterval(() => void this.refreshPrinter(), 5000);
  }

  ngOnDestroy(): void {
    document.removeEventListener('fullscreenchange', this.onFsChange);
    if (this.printerWatch !== undefined) clearInterval(this.printerWatch);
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

  async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Plein écran refusé par le navigateur (ex. hors interaction utilisateur) : on ignore.
    }
  }

  checkPin(): void {
    if (this.pinInput() === this.adminPin) {
      this.pinPhase.set('unlocked');
      this.pinError.set(false);
    } else {
      this.pinError.set(true);
      this.pinInput.set('');
    }
  }

  async saveSettings(): Promise<void> {
    await this.storage.saveSettings({
      theme: 'studio',
      accentOverride: this.accentColor(),
      buttonSize: this.buttonSize(),
      lensRotation: { normal: this.lensNormalRot(), wide: this.lensWideRot() },
    });
    // Applique l'orientation à chaud à l'aperçu de capture (toujours actif derrière la modale).
    this.camera.setLensRotation({ normal: this.lensNormalRot(), wide: this.lensWideRot() });
    this.theme.apply('studio', this.accentColor());
    document.documentElement.style.setProperty('--pb-btn-scale', String(this.buttonSize()));
    this.activeTab.set('settings');
  }

  onStickerFile(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      const label = file.name.replace(/\.[^.]+$/, '');
      const img = new Image();
      img.onload = () => {
        this.decoService.addCustomSticker({
          label, dataUrl, aspect: img.naturalWidth / img.naturalHeight,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }

  async removeSticker(id: string): Promise<void> {
    await this.decoService.removeCustomSticker(id);
  }
}
