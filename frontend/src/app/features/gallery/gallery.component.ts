import { Component, OnChanges, signal, computed, inject, output, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StorageService, Photo } from '../../core/services/storage.service';
import { PrintWatchService } from '../../core/services/print-watch.service';

@Component({
  selector: 'app-gallery',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './gallery.component.html',
  styleUrl: './gallery.component.scss',
})
export class GalleryComponent implements OnChanges {
  protected storage = inject(StorageService);
  protected printWatch = inject(PrintWatchService);

  open = input(false);
  close = output<void>();
  edit = output<Photo>();
  photosChanged = output<number>();

  photos = signal<Photo[]>([]);
  selected = signal<Photo | null>(null);
  viewTab = signal<'deco' | 'raw'>('deco');
  /** Id de la photo en cours d'impression (null = aucune). */
  printingId = signal<string | null>(null);
  printError = signal<string | null>(null);

  printedCount = computed(() => this.photos().filter(p => p.printed).length);
  selectedIndex = computed(() => {
    const cur = this.selected();
    return cur ? this.photos().findIndex(p => p.id === cur.id) : -1;
  });

  ngOnChanges(): void {
    if (this.open()) this.reload();
  }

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

  async deletePhoto(p: Photo): Promise<void> {
    await this.storage.deletePhoto(p.id);
    await this.reload();
    if (this.selected()?.id === p.id) this.selected.set(null);
  }

  async printPhoto(p: Photo): Promise<void> {
    if (this.printingId()) return;
    this.printingId.set(p.id);
    this.printError.set(null);
    try {
      // Imprime la version actuellement affichée (onglet « Avec déco » / « Sans déco »).
      const r = await this.storage.print(p.id, this.viewTab());
      // Mise à jour locale du badge « imprimée » : pas de rechargement complet.
      const mark = (x: Photo): Photo => (x.id === p.id ? { ...x, printed: true } : x);
      this.photos.update(list => list.map(mark));
      this.selected.update(cur => (cur ? mark(cur) : cur));
      void this.printWatch.watch(r.jobId);
    } catch {
      this.printError.set("Erreur d'impression — vérifie l'imprimante (papier, cartouche) ou débloque la file dans l'admin.");
    } finally {
      this.printingId.set(null);
    }
  }

  photoFileUrl(p: Photo): string { return this.storage.getPhotoUrl(p.filename); }
  /** Source de la grille : miniature si dispo (onglet décoré), sinon fichier plein. */
  gridUrl(p: Photo): string {
    if (this.viewTab() === 'raw') return this.photoRawUrl(p) ?? this.photoFileUrl(p);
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
