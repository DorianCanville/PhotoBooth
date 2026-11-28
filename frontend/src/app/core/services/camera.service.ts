import { Injectable, signal } from '@angular/core';

export type LensMode = 'normal' | 'wide';

/**
 * Aperçu caméra de la borne.
 *
 * ARCHITECTURE (refonte 2026-09-06) — le flux ne vient plus de `getUserMedia`.
 * Les capteurs sont des caméras CSI pilotées par libcamera ; la couche de
 * compatibilité V4L2 (`libcamerify`) n'exposait qu'UN SEUL capteur à Chromium,
 * derrière 22 « caméras » aux libellés identiques et tronqués. La borne
 * affichait donc toujours l'imx708 (grand angle), quel que soit l'objectif
 * choisi, et la 64MP restait inutilisable. Voir `electron/camera.js`.
 *
 * AFFICHAGE PAR CANVAS (et non par <img>) — mesuré le 2026-09-06 : pointer une
 * `<img>` sur le flux MJPEG plafonne à ~33 images/s affichées quoi qu'on fasse
 * (résolution, flags GPU, plateforme X11/Wayland : tous testés, sans effet),
 * alors que le décodage ne coûte que 6,8 ms par image. En décodant nous-mêmes
 * avec `createImageBitmap` et en peignant dans un canvas, on affiche les 60
 * images/s produites. C'était la cause du manque de fluidité de l'aperçu.
 *
 * LATENCE : on ne met JAMAIS d'images en file d'attente. Si le décodage prend
 * du retard, les images intermédiaires sont abandonnées et seule la plus
 * récente est peinte — sinon le retard s'accumulerait indéfiniment.
 *
 * INVARIANT (SPECIFICATION.md §3) : flux UNIQUE, résolution FIXE (1920×1080),
 * capture depuis le flux live.
 */
/**
 * Compteurs du flux, rafraîchis chaque seconde. Mesurés aux deux bouts de la
 * chaîne : `recvFps` est ce que le processus principal livre, `paintFps` ce qui
 * arrive réellement à l'écran. Un écart entre les deux = le décodage ne suit
 * pas ; `dropFps` compte alors les images abandonnées.
 */
/** Réglages du flux remontés par le processus principal (electron/camera.js). */
export interface CameraSettings {
  fps: number;
  quality: number;
  denoise: string;
  tuning: string;
}

export interface CameraStats {
  recvFps: number;
  paintFps: number;
  dropFps: number;
  koPerFrame: number;
  mbPerSec: number;
  /** Durée moyenne de `createImageBitmap` + peinture, en ms. */
  decodeMs: number;
  /** Âge moyen d'une image au moment où elle s'affiche, en ms. */
  lagMs: number;
}

@Injectable({ providedIn: 'root' })
export class CameraService {
  readonly ready = signal(false);
  readonly error = signal<string | null>(null);

  /** Objectifs associés à un capteur détecté (bouton grisé sinon). */
  readonly availableLenses = signal<LensMode[]>([]);

  /** Capteur réellement affiché — publié pour l'affichage de diagnostic admin. */
  readonly activeSensor = signal<string | null>(null);
  /** Zone mesurée par l'autofocus, `[x, y, w, h]` en fractions du cadre, ou
   *  `null` quand la mise au point est fixe. Sert au repère de l'aperçu. */
  readonly afWindow = signal<number[] | null>(null);
  /** Mise au point fixe active (en dioptries), le cas échéant. */
  readonly lensPosition = signal<string | null>(null);
  /** Réglages du flux tels qu'appliqués par le processus principal. */
  readonly settings = signal<CameraSettings | null>(null);
  /** Mesures temps réel du flux (panneau de diagnostic). */
  readonly stats = signal<CameraStats | null>(null);

  // Compteurs bruts, remis à zéro à chaque seconde par `statsTimer`.
  private recvCount = 0;
  private recvBytes = 0;
  private paintCount = 0;
  private dropCount = 0;
  private decodeMsTotal = 0;
  private lagMsTotal = 0;
  private pendingAt = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  private canvasEl: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private lensesResolved = false;

  // Boucle de lecture du flux. `abort` coupe le fetch, `running` arrête la
  // boucle de décodage ; `pendingJpeg` ne retient QUE la dernière image reçue.
  private abort: AbortController | null = null;
  private running = false;
  private pendingJpeg: Uint8Array | null = null;

  // Rotation appliquée à l'aperçu ET à la photo, par objectif (0 ou 180°) :
  // corrige les caméras physiquement montées à l'envers. Surchargée par les
  // réglages admin via setLensRotation().
  private lensRotation: Record<LensMode, number> = { normal: 180, wide: 0 };
  private currentLens: LensMode = 'normal';

  // SOURCE DE VÉRITÉ UNIQUE de la rotation courante. Le template compose la
  // transform (`scaleX(-1) rotate(...)`) à partir de ce signal : écrire aussi
  // `style.transform` en impératif provoquait des retournements aléatoires.
  readonly rotationDeg = signal(0);

  private get bridge() {
    return typeof window !== 'undefined' ? window.photobooth : undefined;
  }

  /** Configure la rotation par objectif (degrés) ; s'applique à chaud. */
  setLensRotation(map: Partial<Record<LensMode, number>>): void {
    this.lensRotation = { ...this.lensRotation, ...map };
    this.rotationDeg.set(this.normalizeDeg(this.lensRotation[this.currentLens]));
  }

  private normalizeDeg(deg: number): number {
    return (((deg ?? 0) % 360) + 360) % 360;
  }

  /**
   * Découvre les objectifs disponibles. L'association objectif → capteur est
   * faite côté processus principal par NOM de capteur (`arducam_64mp`,
   * `imx708`) : fiable au reboot, contrairement aux libellés V4L2.
   */
  async resolveDevices(): Promise<void> {
    if (this.lensesResolved) return;
    const bridge = this.bridge;
    if (!bridge) {
      this.error.set('Aperçu indisponible : la borne doit être lancée via electron/run.sh');
      this.availableLenses.set([]);
      return;
    }
    const lenses = (await bridge.cameraLenses()) as LensMode[];
    this.availableLenses.set(lenses);
    this.lensesResolved = true;
  }

  /** Ouvre le flux d'un objectif et le peint dans le canvas fourni. */
  async start(canvasEl: HTMLCanvasElement, lens: LensMode = 'normal'): Promise<void> {
    await this.stop();
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext('2d', { alpha: false, desynchronized: true });
    this.ready.set(false);
    this.error.set(null);

    try {
      const bridge = this.bridge;
      if (!bridge) throw new Error('Pont Electron absent (lancer via electron/run.sh)');

      await this.resolveDevices();
      const info = await bridge.cameraStart(lens);

      // Le canvas travaille à la résolution native du flux ; la mise à l'échelle
      // vers l'écran est faite en CSS (object-fit: contain).
      canvasEl.width = info.width;
      canvasEl.height = info.height;

      this.currentLens = lens;
      this.rotationDeg.set(this.normalizeDeg(this.lensRotation[lens]));
      this.activeSensor.set(`${info.sensor ?? 'caméra ' + info.index} · ${info.width}×${info.height}`);
      // Zone de mesure de l'autofocus, pour le repère de diagnostic de l'aperçu.
      this.afWindow.set(info.afWindow ?? null);
      this.lensPosition.set(info.lensPosition ?? null);
      this.settings.set(info.settings ?? null);
      this.startStats();

      this.running = true;
      this.streamRetries = 0;
      void this.readStream(info.url);
      void this.decodeLoop();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Lit le flux `multipart/x-mixed-replace` et retient la dernière image reçue.
   * On s'appuie sur le `Content-Length` de chaque partie (émis par
   * electron/camera.js) plutôt que de chercher les marqueurs JPEG octet par
   * octet : c'est exact et bien moins coûteux.
   */
  private async readStream(url: string): Promise<void> {
    this.abort = new AbortController();
    try {
      const res = await fetch(url, { signal: this.abort.signal });
      const reader = res.body!.getReader();

      // Analyseur multipart INCRÉMENTAL. La version précédente reconcaténait
      // tout le tampon à chaque morceau reçu (`new Uint8Array(buf.length + …)`)
      // et re-balayait l'en-tête depuis l'octet 0 : coût quadratique en taille
      // d'image. Tolérable avec les images de ~25 ko du 1280×960, plus du tout
      // à ~127 ko — et ce surcoût tombait sur le thread qui décode justement les
      // images. On lit désormais en un seul passage, avec une allocation par
      // image et rien de recopié.
      const decoder = new TextDecoder();
      const hdr = new Uint8Array(512);   // les en-têtes de partie font ~100 o
      let hdrLen = 0;
      let body: Uint8Array | null = null;
      let bodyLen = 0;
      let bodyPos = 0;

      let ended = false;
      while (this.running) {
        const { value, done } = await reader.read();
        if (done) { ended = true; break; }

        let off = 0;
        while (off < value.length) {
          if (body) {
            // Corps de taille connue : recopie directe, sans recherche.
            const n = Math.min(bodyLen - bodyPos, value.length - off);
            body.set(value.subarray(off, off + n), bodyPos);
            bodyPos += n;
            off += n;
            if (bodyPos === bodyLen) {
              // Une image encore en attente est écrasée : c'est un abandon, et
              // c'est justement ce qu'il faut voir quand le décodage ne suit pas.
              if (this.pendingJpeg) this.dropCount++;
              this.pendingJpeg = body;
              this.pendingAt = performance.now();
              this.recvCount++;
              this.recvBytes += bodyLen;
              body = null;
            }
            continue;
          }

          // En-tête : accumulation jusqu'à la ligne vide (\r\n\r\n).
          const b = value[off++];
          if (hdrLen < hdr.length) hdr[hdrLen++] = b;
          if (
            hdrLen >= 4 &&
            hdr[hdrLen - 4] === 13 && hdr[hdrLen - 3] === 10 &&
            hdr[hdrLen - 2] === 13 && hdr[hdrLen - 1] === 10
          ) {
            const m = /Content-Length:\s*(\d+)/i.exec(decoder.decode(hdr.subarray(0, hdrLen)));
            hdrLen = 0;
            if (m) {
              bodyLen = Number(m[1]);
              bodyPos = 0;
              body = new Uint8Array(bodyLen);
            }
          }
        }
      }
      // Fin de flux alors qu'on est censé tourner. Ça arrive quand la connexion
      // multipart se termine (le serveur envoie `Connection: close`), typiquement
      // sur une bascule d'objectif. Avant, on sortait d'ici SANS RIEN DIRE :
      // `decodeLoop` continuait à vide et l'aperçu restait figé sur sa dernière
      // image, sans message. On relance donc, et on ne se tait qu'en cas
      // d'échec répété.
      if (ended && this.running) await this.restartStream(url);
    } catch (e) {
      if (this.running) this.error.set('Flux caméra interrompu');
    }
  }

  /**
   * Relance la lecture après une fin de flux inattendue. Bornée : au-delà de
   * `MAX_RETRIES` on affiche l'erreur plutôt que de boucler indéfiniment sur un
   * flux mort.
   */
  private streamRetries = 0;
  private static readonly MAX_RETRIES = 3;

  private async restartStream(url: string): Promise<void> {
    if (this.streamRetries >= CameraService.MAX_RETRIES) {
      this.error.set('Flux caméra interrompu — redémarrer la borne');
      return;
    }
    this.streamRetries++;
    await new Promise((r) => setTimeout(r, 300));
    if (this.running) void this.readStream(url);
  }


  /**
   * Décode et peint en continu. Ne traite QUE la dernière image disponible :
   * les images arrivées pendant un décodage sont abandonnées, ce qui borne la
   * latence quoi qu'il arrive.
   */
  private async decodeLoop(): Promise<void> {
    while (this.running) {
      const jpeg = this.pendingJpeg;
      if (!jpeg || !this.ctx) {
        await new Promise((r) => requestAnimationFrame(() => r(null)));
        continue;
      }
      const receivedAt = this.pendingAt;
      this.pendingJpeg = null;
      try {
        const t0 = performance.now();
        const bmp = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }));
        this.ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const t1 = performance.now();
        this.decodeMsTotal += t1 - t0;
        this.lagMsTotal += t1 - receivedAt;
        this.paintCount++;
        if (!this.ready()) this.ready.set(true);
      } catch {
        /* image corrompue (flux tronqué) : on passe à la suivante */
      }
    }
  }

  /** Agrège les compteurs une fois par seconde, puis les remet à zéro. */
  private startStats(): void {
    this.stopStats();
    this.statsTimer = setInterval(() => {
      const paint = this.paintCount || 1;
      this.stats.set({
        recvFps: this.recvCount,
        paintFps: this.paintCount,
        dropFps: this.dropCount,
        koPerFrame: this.recvCount ? this.recvBytes / this.recvCount / 1024 : 0,
        mbPerSec: this.recvBytes / 1024 / 1024,
        decodeMs: this.decodeMsTotal / paint,
        lagMs: this.lagMsTotal / paint,
      });
      this.recvCount = this.recvBytes = this.paintCount = this.dropCount = 0;
      this.decodeMsTotal = this.lagMsTotal = 0;
    }, 1000);
  }

  private stopStats(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
  }

  async stop(): Promise<void> {
    this.stopStats();
    this.stats.set(null);
    this.running = false;
    this.abort?.abort();
    this.abort = null;
    this.pendingJpeg = null;
    this.canvasEl = null;
    this.ctx = null;
    this.ready.set(false);
    this.activeSensor.set(null);
    await this.bridge?.cameraStop();
  }

  /** Vrai si l'objectif est associé à un capteur détecté. */
  isLensAvailable(lens: LensMode): boolean {
    return this.availableLenses().includes(lens);
  }

  /**
   * Capture une image depuis le flux live (jamais de bascule « still mode » :
   * c'est ce qui figeait le pipeline libcamera). La dernière image peinte dans
   * le canvas d'aperçu fait foi — ce que l'invité voit est ce qu'il obtient.
   */
  captureFrame(zoom: number = 1): HTMLCanvasElement | null {
    const src = this.canvasEl;
    if (!src || !this.ready()) return null;

    const vw = src.width;
    const vh = src.height;
    if (!vw || !vh) return null;

    // Région source (recadrage centré pour le zoom). Le canvas de sortie prend
    // la taille native de la zone capturée : pas de sur-échantillonnage.
    const sw = vw / zoom;
    const sh = vh / zoom;
    const sx = (vw - sw) / 2;
    const sy = (vh - sh) / 2;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sw);
    canvas.height = Math.round(sh);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // On retourne la photo comme l'aperçu (seul 180° est géré : un 90°/270°
    // changerait les dimensions du canvas). La photo n'est PAS mise en miroir,
    // contrairement à l'aperçu selfie.
    if (this.rotationDeg() === 180) {
      ctx.translate(canvas.width, canvas.height);
      ctx.rotate(Math.PI);
    }
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

    return canvas;
  }
}
