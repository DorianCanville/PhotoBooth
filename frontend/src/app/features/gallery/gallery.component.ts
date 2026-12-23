import { Component, OnChanges, OnDestroy, signal, computed, inject, output, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StorageService, Photo, PrinterStatus } from '../../core/services/storage.service';
import { ThumbnailService } from '../../core/services/thumbnail.service';

@Component({
  selector: 'app-gallery',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './gallery.component.html',
  styleUrl: './gallery.component.scss',
})
export class GalleryComponent implements OnChanges, OnDestroy {
  protected storage = inject(StorageService);
  private thumbs = inject(ThumbnailService);

  open = input(false);
  close = output<void>();
  photosChanged = output<number>();

  photos = signal<Photo[]>([]);
  selected = signal<Photo | null>(null);
  viewTab = signal<'deco' | 'raw'>('deco');
  /** Id de la photo en cours d'impression (null = aucune). */
  printingId = signal<string | null>(null);
  printError = signal<string | null>(null);
  /** Photo dont la suppression attend une confirmation. */
  confirmDelete = signal<Photo | null>(null);
  /** Message d'avancement du tirage (envoyé / déjà en file). */
  printMsg = signal<string | null>(null);
  /** État réel de l'imprimante, rafraîchi tant que la galerie est ouverte. */
  printer = signal<PrinterStatus | null>(null);

  private watch?: number;
  private lastQueued = -1;

  printedCount = computed(() => this.photos().filter(p => p.printed).length);
  selectedIndex = computed(() => {
    const cur = this.selected();
    return cur ? this.photos().findIndex(p => p.id === cur.id) : -1;
  });

  ngOnChanges(): void {
    if (this.open()) {
      this.reload();
      this.startWatch();
      // Rattrapage des miniatures manquantes : chaque tuile bascule sur sa
      // miniature dès qu'elle est prête (sans recharger toute la liste).
      void this.thumbs.backfill(u =>
        this.photos.update(list => list.map(p => (p.id === u.id ? { ...p, ...u } : p))));
    } else {
      this.stopWatch();
    }
  }

  ngOnDestroy(): void { this.stopWatch(); }

  // ── Suivi de l'imprimante ──────────────────────────────────────────────────
  // `print` rend la main dès que CUPS accepte le travail : c'est ce sondage qui
  // dit si le tirage est réellement sorti (voir electron/printer.js et
  // IMPRESSION-FILE-ATTENTE.md, incident du 2026-09-09).
  private startWatch(): void {
    if (this.watch !== undefined) return;
    void this.refreshPrinter();
    this.watch = window.setInterval(() => void this.refreshPrinter(), 5000);
  }

  private stopWatch(): void {
    if (this.watch === undefined) return;
    clearInterval(this.watch);
    this.watch = undefined;
  }

  private async refreshPrinter(): Promise<void> {
    try {
      const st = await this.storage.printerStatus();
      this.printer.set(st);
      // La file a bougé : un tirage est sorti (ou vient d'entrer) → les badges
      // « imprimée » et les statuts des photos ont changé côté métadonnées.
      if (st.queued !== this.lastQueued) {
        this.lastQueued = st.queued;
        await this.reload();
      }
    } catch {
      this.printer.set(null);
    }
  }

  /** Ce tirage est-il déjà dans la file ? (empêche le double appui) */
  isQueued(p: Photo): boolean { return p.printStatus === 'queued'; }

  async reload(): Promise<void> {
    const list = await this.storage.getPhotos();
    const sorted = [...list].reverse();
    this.photos.set(sorted);
    this.photosChanged.emit(list.length);
  }

  openPhoto(p: Photo): void {
    this.selected.set(p);
    this.viewTab.set('deco');
  }

  closeViewer(): void { this.selected.set(null); }

  /** Après confirmation seulement : efface le vrai fichier (spéc §7). */
  async deletePhoto(p: Photo): Promise<void> {
    this.confirmDelete.set(null);
    try {
      await this.storage.deletePhoto(p.id);
    } catch (e) {
      console.error('[Galerie] suppression échouée :', e);
      this.printError.set("La photo n'a pas pu être supprimée.");
      return;
    }
    await this.reload();
    if (this.selected()?.id === p.id) this.selected.set(null);
  }

  async printPhoto(p: Photo): Promise<void> {
    if (this.printingId()) return;
    this.printingId.set(p.id);
    this.printError.set(null);
    this.printMsg.set(null);
    try {
      // Imprime la version actuellement affichée (onglet « Avec déco » / « Sans déco »).
      const res = await this.storage.print(p, p.filenameRaw ? this.viewTab() : 'deco');
      this.printMsg.set(
        res.duplicate
          ? 'Ce tirage est déjà en file — rien n\'a été ajouté.'
          : 'Tirage envoyé à l\'imprimante (sortie dans ~45 s).'
      );
      this.lastQueued = -1; // force un rechargement au prochain sondage
      await this.refreshPrinter();
    } catch (e) {
      // Message réel de l'imprimante (bloquée, arrêtée, file pleine…) plutôt
      // qu'un « Erreur impression » opaque qui poussait à rappuyer.
      this.printError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.printingId.set(null);
    }
  }

  photoFileUrl(p: Photo): string { return this.storage.getPhotoUrl(p.filename); }
  /**
   * Source de la grille : TOUJOURS une miniature 480×320 quand elle existe
   * (les deux onglets). Un JPEG plein (jusqu'à 6000 px) par tuile faisait
   * saccader le défilement ; les manquantes sont générées par ThumbnailService.
   */
  gridUrl(p: Photo): string {
    if (this.viewTab() === 'raw' && p.filenameRaw) {
      if (p.filenameThumbRaw) return this.storage.getPhotoUrl(p.filenameThumbRaw);
      return this.photoRawUrl(p) ?? this.photoFileUrl(p);
    }
    return p.filenameThumb ? this.storage.getPhotoUrl(p.filenameThumb) : this.photoFileUrl(p);
  }
  photoRawUrl(p: Photo): string | null {
    return p.filenameRaw ? this.storage.getPhotoUrl(p.filenameRaw) : null;
  }

  navigate(dir: 1 | -1): void {
    const list = this.photos();
    const idx = this.selectedIndex();
    if (idx < 0) return;
    const next = list[idx + dir];
    if (next) this.selected.set(next);
  }

  // ── Balayage tactile gauche/droite dans la visionneuse (pointer events) ──
  private swipeX: number | null = null;
  private swipeY = 0;

  swipeStart(e: PointerEvent): void {
    if ((e.target as HTMLElement).closest('button')) return;
    this.swipeX = e.clientX;
    this.swipeY = e.clientY;
  }

  swipeEnd(e: PointerEvent): void {
    if (this.swipeX === null) return;
    const dx = e.clientX - this.swipeX;
    const dy = e.clientY - this.swipeY;
    this.swipeX = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) this.navigate(dx < 0 ? 1 : -1);
  }

  swipeCancel(): void { this.swipeX = null; }
}
