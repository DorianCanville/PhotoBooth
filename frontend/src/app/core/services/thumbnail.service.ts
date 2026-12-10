import { Injectable, inject } from '@angular/core';
import { StorageService, Photo } from './storage.service';
import { THUMB_W, THUMB_H } from './compositing.service';

/**
 * Génère les miniatures manquantes des anciennes photos (galerie fluide).
 *
 * Sans miniature, la grille chargeait les JPEG pleine taille (jusqu'à 6000 px,
 * plusieurs Mo) : leur décodage pendant le défilement faisait saccader la
 * galerie. Le décodage + la réduction passent par `createImageBitmap` (fil
 * d'arrière-plan de Chromium) et un `OffscreenCanvas` : le fil principal
 * n'est quasiment pas sollicité. Une photo à la fois, dans l'ordre récent →
 * ancien (ce que la galerie montre en premier).
 */
@Injectable({ providedIn: 'root' })
export class ThumbnailService {
  private storage = inject(StorageService);
  private running = false;

  /** Lance le rattrapage (sans effet s'il tourne déjà). Rend le nb de photos traitées. */
  async backfill(onUpdate?: (p: Photo) => void): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      const list = [...(await this.storage.getPhotos())].reverse();
      for (const p of list) {
        const needDeco = !p.filenameThumb;
        const needRaw = !!p.filenameRaw && !p.filenameThumbRaw;
        if (!needDeco && !needRaw) continue;
        try {
          const thumb = needDeco ? await this.makeThumb(p.filename) : undefined;
          const thumbRaw = needRaw ? await this.makeThumb(p.filenameRaw!) : undefined;
          const updated = await this.storage.setThumbs(p.id, { thumb, thumbRaw });
          if (updated) { done++; onUpdate?.(updated); }
        } catch (e) {
          console.warn('[thumbs] miniature impossible pour', p.id, e);
        }
        // Laisse respirer l'interface entre deux photos.
        await new Promise(r => setTimeout(r, 50));
      }
    } finally {
      this.running = false;
    }
    return done;
  }

  /** JPEG plein → miniature 3:2 THUMB_W×THUMB_H (recadrage « cover »). */
  private async makeThumb(filename: string): Promise<Blob> {
    const bytes = await this.storage.readPhotoFile(filename);
    const blob = new Blob([bytes as BlobPart], { type: 'image/jpeg' });
    // Décodage directement à ~2× la taille cible : bien moins de mémoire.
    const bmp = await createImageBitmap(blob, { resizeWidth: THUMB_W * 2, resizeQuality: 'medium' });
    try {
      const c = new OffscreenCanvas(THUMB_W, THUMB_H);
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const scale = Math.max(THUMB_W / bmp.width, THUMB_H / bmp.height);
      const sw = THUMB_W / scale, sh = THUMB_H / scale;
      ctx.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, THUMB_W, THUMB_H);
      return await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    } finally {
      bmp.close();
    }
  }
}
