import { Component, OnChanges, OnDestroy, signal, inject, output, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StorageService, Photo, PrinterStatus } from '../../core/services/storage.service';

@Component({
  selector: 'app-gallery',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './gallery.component.html',
  styleUrl: './gallery.component.scss',
})
export class GalleryComponent implements OnChanges, OnDestroy {
  protected storage = inject(StorageService);

  open = input(false);
  close = output<void>();
  edit = output<Photo>();
  photosChanged = output<number>();

  photos = signal<Photo[]>([]);
  selected = signal<Photo | null>(null);
  viewTab = signal<'deco' | 'raw'>('deco');
  printing = signal(false);
  printError = signal<string | null>(null);
  /** Message d'avancement du tirage (envoyé / déjà en file). */
  printMsg = signal<string | null>(null);
  /** État réel de l'imprimante, rafraîchi tant que la galerie est ouverte. */
  printer = signal<PrinterStatus | null>(null);

  private watch?: number;
  private lastQueued = -1;

  ngOnChanges(): void {
    if (this.open()) {
      this.reload();
      this.startWatch();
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

  async deletePhoto(p: Photo): Promise<void> {
    await this.storage.deletePhoto(p.id);
    await this.reload();
    if (this.selected()?.id === p.id) this.selected.set(null);
  }

  async printPhoto(p: Photo): Promise<void> {
    this.printing.set(true);
    this.printError.set(null);
    this.printMsg.set(null);
    try {
      // Imprime la version actuellement affichée (onglet « Avec déco » / « Sans déco »).
      const res = await this.storage.print(p.id, this.viewTab());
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
      this.printing.set(false);
    }
  }

  photoFileUrl(p: Photo): string { return this.storage.getPhotoUrl(p.filename); }
  photoRawUrl(p: Photo): string | null {
    return p.filenameRaw ? this.storage.getPhotoUrl(p.filenameRaw) : null;
  }

  navigate(dir: 1 | -1): void {
    const list = this.photos();
    const cur = this.selected();
    if (!cur) return;
    const idx = list.findIndex(p => p.id === cur.id);
    const next = list[idx + dir];
    if (next) this.selected.set(next);
  }
}
