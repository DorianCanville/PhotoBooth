import { Injectable } from '@angular/core';

export interface Decoration {
  id: string;
  // Image uniquement (stickers et texte retirés, spéc §6).
  kind: 'image';
  x: number; // % of canvas width
  y: number; // % of canvas height
  scale: number;
  rotate: number;
  sourceId?: string;
  imageUrl?: string; // raw data URL, kept so image decos survive a reload
}

// Format de sortie 3:2 depuis le 2026-09-06 : c'est EXACTEMENT le rapport d'un
// tirage SELPHY 10×15, donc plus aucun rognage à l'impression — ce que le cadre
// montre à l'écran est ce qui sort sur papier. (Avant : 2400×1800, 4:3.)
//
// Depuis le Canon EOS R10 (2026-11-28, spéc §12) la source est NATIVEMENT 3:2
// (6000×4000) : aucun rognage, sortie bornée à PHOTO_MAX_W → 4000×2667.
// 1620×1080 n'est plus qu'un plancher, atteint par la photo de secours prise
// depuis le live view (~960×640).
export const PHOTO_W = 1620;
export const PHOTO_H = 1080;
// Plafond de largeur de sortie : limite la taille fichier / le temps canvas
// même quand la source still dépasse (capteur 64MP, etc.).
export const PHOTO_MAX_W = 4000;
// ── Géométrie du tirage (spéc §1.1, MESURÉE le 2026-12-21) ──────────────────
// Page du pilote Gutenprint « Postcard » : 449,28 × 299,52 pt = 158,496 ×
// 105,664 mm, exactement 3:2 (`StpiShrinkOutput=Expand`). Seule une partie de
// la page tombe sur la carte, et la SELPHY la place DÉCALÉE vers la droite.
// Mesure : carte test pleine page (1 couleur par mm depuis le bord, travail
// CUPS 32), bande vue au bord du papier : n° 13 à gauche, n° 0 à droite, n° 5
// en haut et en bas. Valeur retenue = milieu de la bande (±0,5 mm).
// (Avant : 148 × 100 mm supposés + décalage 5 mm mesuré sur un photomaton,
// appliqué au photomaton seulement — la photo simple perdait ~13 mm à gauche.)
// SOURCE UNIQUE : applyPrintGeometryCss() en déduit les variables CSS.
export const PAGE_MM_W = 158.496;
export const PAGE_MM_H = 105.664;
export const PRINT_LOST_LEFT_MM = 13.5;
export const PRINT_LOST_RIGHT_MM = 0.5;
export const PRINT_LOST_TOP_MM = 5.5;
export const PRINT_LOST_BOTTOM_MM = 5.5;
/** Zone visible sur la carte, en mm de page (repère du fichier). */
export const VIS_X_MM = PRINT_LOST_LEFT_MM;
export const VIS_Y_MM = PRINT_LOST_TOP_MM;
export const VIS_W_MM = PAGE_MM_W - PRINT_LOST_LEFT_MM - PRINT_LOST_RIGHT_MM; // 144,496
export const VIS_H_MM = PAGE_MM_H - PRINT_LOST_TOP_MM - PRINT_LOST_BOTTOM_MM; // 94,664
/** Rapport largeur/hauteur de la carte telle qu'elle apparaît dans le fichier. */
export const VIS_RATIO = VIS_W_MM / VIS_H_MM; // ≈ 1,526
/** Photo simple sur la page d'impression : la photo 3:2 COUVRE la zone visible,
 *  centrée dessus (≈ 0,8 mm rognés en haut et en bas, rien sur les côtés). */
const PHOTO_ON_PAGE_W_MM = Math.max(VIS_W_MM, VIS_H_MM * 1.5);
const PHOTO_ON_PAGE_H_MM = PHOTO_ON_PAGE_W_MM / 1.5;
export const PHOTO_ON_PAGE_X_MM = VIS_X_MM + (VIS_W_MM - PHOTO_ON_PAGE_W_MM) / 2;
export const PHOTO_ON_PAGE_Y_MM = VIS_Y_MM + (VIS_H_MM - PHOTO_ON_PAGE_H_MM) / 2;

/**
 * Pose sur <html> la géométrie du tirage pour le CSS. Dans un cadre « carte »
 * de rapport `--pb-card-ratio` :
 *   - une PAGE entière (photomaton) prend --pb-print-w/h/left/top ;
 *   - une PHOTO simple prend --pb-photo-w/h/left/top.
 * (pourcentages du cadre carte). Appelé au démarrage (app.ts).
 */
export function applyPrintGeometryCss(root: HTMLElement = document.documentElement): void {
  const pct = (v: number) => `${(v * 100).toFixed(4)}%`;
  root.style.setProperty('--pb-card-ratio', VIS_RATIO.toFixed(5));
  root.style.setProperty('--pb-print-w', pct(PAGE_MM_W / VIS_W_MM));
  root.style.setProperty('--pb-print-h', pct(PAGE_MM_H / VIS_H_MM));
  root.style.setProperty('--pb-print-left', pct(-VIS_X_MM / VIS_W_MM));
  root.style.setProperty('--pb-print-top', pct(-VIS_Y_MM / VIS_H_MM));
  root.style.setProperty('--pb-photo-w', pct(PHOTO_ON_PAGE_W_MM / VIS_W_MM));
  root.style.setProperty('--pb-photo-h', pct(PHOTO_ON_PAGE_H_MM / VIS_H_MM));
  root.style.setProperty('--pb-photo-left', pct((PHOTO_ON_PAGE_X_MM - VIS_X_MM) / VIS_W_MM));
  root.style.setProperty('--pb-photo-top', pct((PHOTO_ON_PAGE_Y_MM - VIS_Y_MM) / VIS_H_MM));
}

// Photomaton (rafale ×4, spéc §4) : grille 2×2 dans la zone visible, en mm de page.
const MONTAGE_MARGIN_MM = 3;
const MONTAGE_GAP_MM = 2.5;
const MONTAGE_RADIUS_MM = 2;
/** Taille d'une case du photomaton (mm) : (zone visible − 2×3 − 2,5)/2. */
export const MONTAGE_CELL_MM_W = (VIS_W_MM - 2 * MONTAGE_MARGIN_MM - MONTAGE_GAP_MM) / 2;
export const MONTAGE_CELL_MM_H = (VIS_H_MM - 2 * MONTAGE_MARGIN_MM - MONTAGE_GAP_MM) / 2;
/** Photomaton : page complète 3:2 (bords perdus compris) à cette largeur. */
const MONTAGE_W = PHOTO_MAX_W;

// Miniature galerie : 3:2 comme la photo, ~480 px de large.
export const THUMB_W = 480;
export const THUMB_H = 320;

/** Résultat d'une prise : version décorée, version brute, miniatures des deux. */
export interface ComposedPhoto {
  deco: Blob;
  raw: Blob;
  thumb: Blob;
  thumbRaw: Blob;
  /** Photomaton : les 4 photos d'origine, copiées seulement dans le dossier
   *  d'export (`sans-deco/`), pas dans la galerie (spéc §4). */
  extras?: Blob[];
  /** Vrai pour un photomaton : le fichier est déjà une PAGE d'impression. */
  page?: boolean;
}

@Injectable({ providedIn: 'root' })
export class CompositingService {
  private imageCache = new Map<string, HTMLImageElement>();
  // Chargements `cacheImage` déjà lancés (ou échoués), par id. Évite de relancer
  // un décodage identique à chaque détection de changement tant que l'image charge
  // (ou si elle est invalide) — `imageUrl()` du calque est appelé depuis le template.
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

  /** Rendu de la base (recadrage « cover » 3:2 de la source) dans un canvas neuf. */
  private renderBase(
    source: HTMLCanvasElement | HTMLImageElement,
    W?: number,
    H?: number,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; outW: number; outH: number } {
    // Format de sortie 3:2 (= tirage 10×15). On garde ce ratio mais on adapte la
    // résolution à la source : pas d'agrandissement d'une petite source, et on
    // exploite la pleine résolution d'une capture still (moins de grain).
    const dstAspect = PHOTO_W / PHOTO_H;
    const srcW = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const srcH = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    const srcAspect = srcW / srcH;

    // Recadrage « cover » : on remplit la sortie en préservant les proportions
    // de la source (pas d'étirement), en rognant les bords qui dépassent. Le
    // cadre d'aperçu de la capture fait la même chose (object-fit: cover dans un
    // cadre 3:2) — WYSIWYG, spéc §1.1. Source Canon 3:2 : aucun rognage.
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
    // Miniature du brut AVANT les décorations (onglet « Sans déco » de la galerie).
    const thumbRawP = this.toJpegBlob(this.thumbOf(canvas, outW, outH), 0.8);
    for (const d of decos) this.drawDecoration(ctx, d, outW, outH);
    // Sans déco : MÊME image, encodée une fois et enregistrée une seule fois (spéc §7).
    const decoP = decos.length ? this.toJpegBlob(canvas, 0.95) : rawP;
    const thumbP = this.toJpegBlob(this.thumbOf(canvas, outW, outH), 0.8);

    const [raw, deco, thumb, thumbRaw] = await Promise.all([rawP, decoP, thumbP, thumbRawP]);
    return { deco, raw, thumb, thumbRaw };
  }

  /** Largeur en pixels d'une case du photomaton dans la page MONTAGE_W. */
  montageCellPx(): { w: number; h: number } {
    const pxPerMm = MONTAGE_W / PAGE_MM_W;
    return { w: Math.round(MONTAGE_CELL_MM_W * pxPerMm), h: Math.round(MONTAGE_CELL_MM_H * pxPerMm) };
  }

  /**
   * Réduit une photo à la taille d'une case du photomaton (recadrage « cover »
   * centré). Fait juste après chaque prise de la rafale : on ne garde pas 4
   * canvas 24 MP en mémoire.
   */
  toMontageCell(source: HTMLCanvasElement | HTMLImageElement): HTMLCanvasElement {
    const { w, h } = this.montageCellPx();
    const sw = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const sh = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    const s = Math.max(w / sw, h / sh);
    const cw = w / s, ch = h / s;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, w, h);
    return c;
  }

  /**
   * Photomaton (spéc §4) : page 3:2 blanche (bords perdus compris), grille 2×2
   * placée dans la zone VISIBLE mesurée (VIS_*_MM), marges 3 mm, 2,5 mm
   * entre les photos, coins arrondis 2 mm. Case sans photo : gris clair.
   */
  composeMontage(cells: (HTMLCanvasElement | null)[]): HTMLCanvasElement {
    const W = MONTAGE_W;
    const H = Math.round(W * PAGE_MM_H / PAGE_MM_W);
    const px = W / PAGE_MM_W;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    const cardX = VIS_X_MM * px;
    const cardY = VIS_Y_MM * px;
    const cw = MONTAGE_CELL_MM_W * px, ch = MONTAGE_CELL_MM_H * px;
    const r = MONTAGE_RADIUS_MM * px;
    for (let i = 0; i < 4; i++) {
      const x = cardX + (MONTAGE_MARGIN_MM + (i % 2) * (MONTAGE_CELL_MM_W + MONTAGE_GAP_MM)) * px;
      const y = cardY + (MONTAGE_MARGIN_MM + Math.floor(i / 2) * (MONTAGE_CELL_MM_H + MONTAGE_GAP_MM)) * px;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, cw, ch, r);
      ctx.clip();
      const cell = cells[i];
      if (cell) {
        ctx.drawImage(cell, x, y, cw, ch);
      } else {
        ctx.fillStyle = '#e6e6e6';
        ctx.fillRect(x, y, cw, ch);
      }
      ctx.restore();
    }
    return c;
  }

  /** Encode une source telle quelle (3:2, sans déco) : photo d'origine de la rafale. */
  async encodeRaw(source: HTMLCanvasElement | HTMLImageElement): Promise<Blob> {
    const { canvas } = this.renderBase(source);
    return this.toJpegBlob(canvas, 0.95);
  }

  /**
   * Page d'impression (spéc §1.1) d'un fichier enregistré. Photo simple : page
   * blanche 3:2 où la photo couvre la zone VISIBLE de la carte, centrée dessus
   * — la SELPHY décale l'image, on compense ici. Photomaton : le fichier EST
   * déjà une page (grille placée par composeMontage) → `null`, imprimé tel quel.
   */
  async printPage(bytes: Uint8Array, isPage?: boolean): Promise<Uint8Array | null> {
    if (isPage) return null;
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
    try {
      if (isPage === undefined && this.looksLikePage(bmp)) return null;
      const W = PHOTO_MAX_W;
      const H = Math.round(W * PAGE_MM_H / PAGE_MM_W);
      const px = W / PAGE_MM_W;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(bmp, PHOTO_ON_PAGE_X_MM * px, PHOTO_ON_PAGE_Y_MM * px,
        PHOTO_ON_PAGE_W_MM * px, PHOTO_ON_PAGE_H_MM * px);
      const blob = await this.toJpegBlob(c, 0.95);
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bmp.close();
    }
  }

  /** Anciens photomatons (sans le drapeau `page`) : la page a une marge
   *  blanche pure à gauche (≥ 13 mm) qu'une photo n'a pratiquement jamais. */
  private looksLikePage(bmp: ImageBitmap): boolean {
    const w = 40, h = 200;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    // Bande gauche de 4 % de la largeur, toute la hauteur.
    ctx.drawImage(bmp, 0, 0, bmp.width * 0.04, bmp.height, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) return false;
    }
    return true;
  }

  /** Réduction 3:2 → THUMB_W×THUMB_H (miniature de grille). */
  private thumbOf(src: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = THUMB_W; c.height = THUMB_H;
    const tctx = c.getContext('2d')!;
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(src, 0, 0, w, h, 0, 0, THUMB_W, THUMB_H);
    return c;
  }

  private drawDecoration(ctx: CanvasRenderingContext2D, deco: Decoration, W: number, H: number): void {
    const cx = (deco.x / 100) * W;
    const cy = (deco.y / 100) * H;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((deco.rotate * Math.PI) / 180);

    if (deco.kind === 'image') {
      const cacheKey = deco.sourceId ?? deco.id;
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
