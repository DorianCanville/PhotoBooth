import { Injectable } from '@angular/core';

export interface Decoration {
  id: string;
  kind: 'sticker' | 'image';
  x: number; // % of canvas width
  y: number; // % of canvas height
  scale: number;
  rotate: number;
  // admin-locked position (cannot be moved/deleted by users)
  locked?: boolean;
  // sticker
  stickerId?: string;
  // image
  sourceId?: string;
  imageUrl?: string; // raw data URL, kept so image decos survive a reload
}

// Format de sortie 3:2 depuis le 2026-09-06 : c'est EXACTEMENT le rapport d'un
// tirage SELPHY 10×15, donc plus aucun rognage à l'impression — ce que le cadre
// montre à l'écran est ce qui sort sur papier. (Avant : 2400×1800, 4:3.)
//
// 1620×1080 = la taille NATIVE du recadrage 3:2 dans le flux 1920×1080. Ce
// plancher servait avant à agrandir en 2400 de large : un ×1,48 qui n'ajoutait
// aucun détail et ne faisait que grossir les artefacts JPEG du flux (cause n°2
// du flou constaté le 2026-09-06). On écrit désormais la résolution réelle.
export const PHOTO_W = 1620;
export const PHOTO_H = 1080;
// Plafond de largeur de sortie : limite la taille fichier / le temps canvas
// même quand la source still dépasse (capteur 64MP, etc.).
export const PHOTO_MAX_W = 4000;

@Injectable({ providedIn: 'root' })
export class CompositingService {
  private imageCache = new Map<string, HTMLImageElement>();

  async loadImage(url: string): Promise<HTMLImageElement> {
    if (this.imageCache.has(url)) return this.imageCache.get(url)!;
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => { this.imageCache.set(url, img); resolve(img); };
      img.onerror = reject;
      img.src = url;
    });
  }

  cacheImage(id: string, dataUrl: string): Promise<HTMLImageElement> {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => { this.imageCache.set(id, img); resolve(img); };
      img.onerror = () => resolve(new Image());
      img.src = dataUrl;
    });
  }

  getCached(id: string): HTMLImageElement | undefined {
    return this.imageCache.get(id);
  }

  async composePhoto(
    source: HTMLCanvasElement | HTMLImageElement,
    decos: Decoration[],
    withDeco: boolean,
    W?: number,
    H?: number,
  ): Promise<string> {
    // Format de sortie 3:2 (= tirage 10×15). On garde ce ratio mais on adapte la
    // résolution à la source : pas d'agrandissement d'une petite source, et on
    // exploite la pleine résolution d'une capture still (moins de grain).
    const dstAspect = PHOTO_W / PHOTO_H;
    const srcW = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const srcH = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    const srcAspect = srcW / srcH;

    // Recadrage « cover » : on remplit la sortie en préservant les proportions
    // de la source (pas d'étirement), en rognant les bords qui dépassent.
    let cropW = srcW, cropH = srcH, cropX = 0, cropY = 0;
    if (srcAspect > dstAspect) {
      cropW = srcH * dstAspect;
      cropX = (srcW - cropW) / 2;
    } else {
      cropH = srcW / dstAspect;
      cropY = (srcH - cropH) / 2;
    }

    // Résolution de sortie : largeur native du crop, bornée à [PHOTO_W, PHOTO_MAX_W].
    // Un appelant peut toujours forcer W/H explicitement.
    const outW = W ?? Math.round(Math.min(Math.max(cropW, PHOTO_W), PHOTO_MAX_W));
    const outH = H ?? Math.round(outW / dstAspect);

    const canvas = document.createElement('canvas');
    canvas.width = outW; canvas.height = outH;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.drawImage(source, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

    if (withDeco) {
      for (const d of decos) {
        this.drawDecoration(ctx, d, outW, outH);
      }
    }

    return canvas.toDataURL('image/jpeg', 0.95);
  }

  private drawDecoration(ctx: CanvasRenderingContext2D, deco: Decoration, W: number, H: number): void {
    const cx = (deco.x / 100) * W;
    const cy = (deco.y / 100) * H;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((deco.rotate * Math.PI) / 180);

    if (deco.kind === 'sticker' || deco.kind === 'image') {
      const cacheKey = deco.sourceId ?? deco.stickerId ?? deco.id;
      const img = this.imageCache.get(cacheKey);
      if (img) {
        const dw = W * 0.22 * deco.scale;
        const aspect = img.naturalWidth / img.naturalHeight;
        const dh = dw / aspect;
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      }
    }

    ctx.restore();
  }
}
