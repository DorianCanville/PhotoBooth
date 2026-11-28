import { Injectable } from '@angular/core';

export interface Decoration {
  id: string;
  kind: 'sticker' | 'text' | 'image';
  x: number; // % of canvas width
  y: number; // % of canvas height
  scale: number;
  rotate: number;
  // admin-locked position (cannot be moved/deleted by users)
  locked?: boolean;
  // sticker
  stickerId?: string;
  // text
  text?: string;
  font?: string;
  weight?: number;
  color?: string;
  bg?: string;
  // image
  sourceId?: string;
  imageUrl?: string; // raw data URL, kept so image decos survive a reload
}

export const PHOTO_W = 2400;
export const PHOTO_H = 1800;
// Plafond de largeur de sortie : limite la taille fichier / le temps canvas
// même quand la source still dépasse (capteur 64MP, etc.).
export const PHOTO_MAX_W = 4000;
// Miniature galerie : 4:3, ~480 px de large (grille 460 px de large côté UI).
export const THUMB_W = 480;
export const THUMB_H = 360;

/** Résultat d'une prise : version décorée, version brute, miniature de la décorée. */
export interface ComposedPhoto {
  deco: Blob;
  raw: Blob;
  thumb: Blob;
}

const TEXT_FONTS: { label: string; value: string; weight: number }[] = [
  { label: 'Élégant (serif)', value: "Georgia, 'Times New Roman', serif", weight: 600 },
  { label: 'Moderne (sans)', value: "'Inter Tight', Helvetica, sans-serif", weight: 700 },
  { label: 'Festif (script)', value: "'Brush Script MT', cursive", weight: 700 },
  { label: 'Bold (Impact)', value: "Impact, 'Arial Black', sans-serif", weight: 900 },
  { label: 'Mono', value: "'JetBrains Mono', monospace", weight: 600 },
];

@Injectable({ providedIn: 'root' })
export class CompositingService {
  private imageCache = new Map<string, HTMLImageElement>();
  // Chargements `cacheImage` déjà lancés (ou échoués), par id. Évite de relancer
  // un décodage identique à chaque détection de changement tant que l'image charge
  // (ou si elle est invalide) — `getStickerUrl()` du calque est appelé depuis le template.
  private loads = new Map<string, { src: string; promise: Promise<HTMLImageElement> }>();

  async loadImage(url: string): Promise<HTMLImageElement> {
    if (this.imageCache.has(url)) return this.imageCache.get(url)!;
    return new Promise((resolve, reject) => {
      const img = new Image();
      // Ceinture et bretelles : une image servie par une autre origine sans CORS
      // « tacherait » (taint) le canvas et ferait échouer toBlob/toDataURL.
      img.crossOrigin = 'anonymous';
      img.onload = () => { this.imageCache.set(url, img); resolve(img); };
      img.onerror = reject;
      img.src = url;
    });
  }

  cacheImage(id: string, dataUrl: string): Promise<HTMLImageElement> {
    const known = this.loads.get(id);
    if (known && known.src === dataUrl) return known.promise;
    const promise = new Promise<HTMLImageElement>(resolve => {
      const img = new Image();
      img.onload = () => { this.imageCache.set(id, img); resolve(img); };
      img.onerror = () => resolve(new Image());
      img.src = dataUrl;
    });
    this.loads.set(id, { src: dataUrl, promise });
    return promise;
  }

  getCached(id: string): HTMLImageElement | undefined {
    return this.imageCache.get(id);
  }

  /** Rendu de la base (recadrage « cover » 4:3 de la source) dans un canvas neuf. */
  private renderBase(
    source: HTMLCanvasElement | HTMLImageElement,
    W?: number,
    H?: number,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; outW: number; outH: number } {
    // Format de sortie 4:3 (impression). On garde ce ratio mais on adapte la
    // résolution à la source : pas d'agrandissement d'une petite source, et on
    // exploite la pleine résolution d'une capture still (moins de grain).
    const dstAspect = PHOTO_W / PHOTO_H;
    const srcW = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const srcH = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    const srcAspect = srcW / srcH;

    // Recadrage « cover » : on remplit la sortie en préservant les proportions
    // de la source (pas d'étirement), en rognant les bords qui dépassent. Pour une
    // source 16:9 c'est exactement le centre 4:3 que montre le cadre d'aperçu
    // de la capture (object-fit: cover dans un cadre 4:3) — WYSIWYG, spéc §1.1.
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
    return { canvas, ctx, outW, outH };
  }

  /** Encodage JPEG asynchrone (hors thread principal), contrairement à toDataURL. */
  private toJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        b => (b ? resolve(b) : reject(new Error('Encodage JPEG impossible'))),
        'image/jpeg',
        quality,
      );
    });
  }

  /** Une seule version (décorée ou brute) en Blob JPEG q=0.95. */
  async composePhoto(
    source: HTMLCanvasElement | HTMLImageElement,
    decos: Decoration[],
    withDeco: boolean,
    W?: number,
    H?: number,
  ): Promise<Blob> {
    const { canvas, ctx, outW, outH } = this.renderBase(source, W, H);
    if (withDeco) {
      for (const d of decos) this.drawDecoration(ctx, d, outW, outH);
    }
    return this.toJpegBlob(canvas, 0.95);
  }

  /**
   * Version brute + décorée + miniature en UN seul rendu de base.
   * `toBlob` fige le contenu du canvas à l'appel : on lance donc l'encodage du
   * brut, PUIS on dessine les décorations sur le même canvas pour la version
   * décorée, puis on réduit celle-ci pour la miniature.
   */
  async composeBundle(
    source: HTMLCanvasElement | HTMLImageElement,
    decos: Decoration[],
  ): Promise<ComposedPhoto> {
    const { canvas, ctx, outW, outH } = this.renderBase(source);
    const rawP = this.toJpegBlob(canvas, 0.95);
    for (const d of decos) this.drawDecoration(ctx, d, outW, outH);
    const decoP = this.toJpegBlob(canvas, 0.95);

    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = THUMB_W; thumbCanvas.height = THUMB_H;
    const tctx = thumbCanvas.getContext('2d')!;
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(canvas, 0, 0, outW, outH, 0, 0, THUMB_W, THUMB_H);
    const thumbP = this.toJpegBlob(thumbCanvas, 0.8);

    const [raw, deco, thumb] = await Promise.all([rawP, decoP, thumbP]);
    return { deco, raw, thumb };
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
    } else if (deco.kind === 'text') {
      const fontSize = 60 * deco.scale * (W / 1920);
      const fontDef = TEXT_FONTS[1];
      const font = deco.font ?? fontDef.value;
      const weight = deco.weight ?? 700;
      ctx.font = `${weight} ${fontSize}px ${font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const m = ctx.measureText(deco.text ?? '');
      const padX = fontSize * 0.5;
      const padY = fontSize * 0.3;
      if (deco.bg && deco.bg !== 'none') {
        const w = m.width + padX * 2;
        const h = fontSize + padY * 2;
        const r = h / 2;
        ctx.fillStyle = deco.bg;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(-w / 2, -h / 2, w, h, r);
        else ctx.rect(-w / 2, -h / 2, w, h);
        ctx.fill();
      } else {
        ctx.shadowColor = 'rgba(0,0,0,0.7)';
        ctx.shadowBlur = 20;
        ctx.shadowOffsetY = 4;
      }
      ctx.fillStyle = deco.color ?? '#ffffff';
      ctx.fillText(deco.text ?? '', 0, 0);
    }

    ctx.restore();
  }
}
