import { Component, OnInit, signal, inject, effect } from '@angular/core';
import { CommonModule } from '@angular/common';
import { CaptureComponent } from './features/capture/capture.component';
import { GalleryComponent } from './features/gallery/gallery.component';
import { AdminComponent } from './features/admin/admin.component';
import { ThemeService } from './core/services/theme.service';
import { StorageService } from './core/services/storage.service';
import { CameraService } from './core/services/camera.service';
import { ThumbnailService } from './core/services/thumbnail.service';
import { applyPrintGeometryCss } from './core/services/compositing.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, CaptureComponent, GalleryComponent, AdminComponent],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit {
  private themeService = inject(ThemeService);
  private storage = inject(StorageService);

  showGallery = signal(false);
  showAdmin = signal(false);
  photoCount = signal(0);

  private camera = inject(CameraService);
  private thumbs = inject(ThumbnailService);
  private pauseTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    // Géométrie du tirage pour le CSS (revue, aperçu carte exacte) — spéc §1.1.
    applyPrintGeometryCss();
    // Galerie ouverte = écran opaque sur l'aperçu : on cesse de le peindre une
    // fois le glissement terminé (0,28 s), et on le reprend DÈS la fermeture
    // pour que l'aperçu soit vivant pendant le glissement retour.
    effect(() => {
      const open = this.showGallery();
      clearTimeout(this.pauseTimer);
      if (open) this.pauseTimer = setTimeout(() => this.camera.setPaused(true), 320);
      else this.camera.setPaused(false);
    });
    // Clé débranchée : on lit de nouveau le PC, le compteur change.
    effect(() => { if (this.storage.keyLost()) void this.recount(); });
  }

  async ngOnInit(): Promise<void> {
    try {
      const s = await this.storage.getSettings();
      const theme = (s['theme'] as any) || 'studio';
      this.themeService.apply(theme);
      // Load initial photo count
      const photos = await this.storage.getPhotos();
      this.photoCount.set(photos.length);
      // Miniatures des anciennes photos, en tâche de fond après le démarrage.
      setTimeout(() => void this.thumbs.backfill(), 4000);
    } catch {
      this.themeService.apply('studio');
    }
  }

  onPhotosChanged(count: number): void {
    this.photoCount.set(count);
  }

  /** Le stockage a pu changer (PC / clé, soirées supprimées) : recompter. */
  async onAdminClosed(): Promise<void> {
    this.showAdmin.set(false);
    await this.recount();
  }

  private async recount(): Promise<void> {
    this.photoCount.set((await this.storage.getPhotos()).length);
  }

  onPhotosSaved(n: number): void {
    this.photoCount.update(c => c + n);
  }
}
