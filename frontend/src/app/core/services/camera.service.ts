import { Injectable, signal } from '@angular/core';
import type { CameraError, CameraSource, CameraStatus } from './storage.service';

/** Boîtier de capture HDMI, reconnu par son libellé (spéc §13.6). */
const HDMI_LABEL_RE = /guermok|ms2130|usb3 video|hdmi/i;
/** Sans image HDMI valide pendant ce délai → secours USB. Le boîtier met ~5 s
 *  à se caler sur le signal à l'ouverture du flux ; 15 s s'est révélé parfois
 *  trop court (bascule USB constatée le 2026-12-06) → 25 s. */
const HDMI_FALLBACK_MS = 25000;
/** Boîtier HDMI absent ou refusant l'ouverture : on réessaie chaque seconde
 *  pendant ce délai avant le secours USB. Une réinitialisation USB du boîtier
 *  (constatée le 2026-12-10, erreurs -71) le fait disparaître ~1-3 s. */
const BOX_WAIT_MS = 10000;
/** Cadence du test de signal HDMI, UNIQUEMENT tant qu'aucune image valide n'a
 *  été vue. Mesuré le 2026-12-06 : chaque relecture des pixels du <video> (même
 *  8 lignes, même via VideoFrame.copyTo) bloque le pipeline ~30-100 ms et fait
 *  tomber l'aperçu de 60 à ~17 i/s. On ne relit donc plus rien une fois l'image
 *  présente. */
const PROBE_MS = 200;
/** Flash : l'obturation suit l'ordre de ~0,3-0,5 s (AF compris, mesuré le
 *  2026-12-06) ; le blanc est tenu jusqu'ici (ou la fin du déclenchement). */
const SHUTTER_MAX_MS = 700;

/**
 * Aperçu + déclenchement de l'appareil photo Canon EOS R10 (SPECIFICATION.md §3, §13).
 *
 * ARCHITECTURE (2026-12-06) :
 *   - APERÇU 'hdmi' (normal) : la sortie HDMI du R10 arrive sur un boîtier de
 *     capture UVC, lu ICI par `getUserMedia` (1920×1080 @ 60) dans un <video>.
 *     Mesuré le 2026-12-06 : 60 i/s affichées, alors que le même flux passé
 *     par le tuyau MJPEG + canvas plafonnait à 43 i/s en 1080p (19 ms de
 *     décodage+peinture par image). Le <video> est en `object-fit: cover` dans
 *     le cadre 3:2 : le centre 3:2 du 16:9 du R10 = exactement la photo.
 *     Tant qu'aucune image valide n'est arrivée (boîtier qui se cale ~5 s),
 *     l'aperçu reste masqué ; 15 s sans image valide → secours 'usb'.
 *   - APERÇU 'usb' (secours) : live view gphoto2 ~960×640 servi en MJPEG par le
 *     processus principal (electron/camera.js), décodé et peint dans un
 *     <canvas> (pas d'<img> : plafond ~33 i/s, spéc §3ter), + avertissement.
 *   - PHOTO : déclenchement réel (24 MP) par USB via `capture()`. En cas
 *     d'échec, photo de SECOURS depuis l'aperçu + message d'erreur.
 *   - OBTURATION : ~0,3-0,5 s après l'ordre (AF compris) ; le R10 coupe alors
 *     son HDMI ~0,25 s, sous le flash. (Ce noir n'est PAS guetté : lire les
 *     pixels du <video> coûte trop cher, voir PROBE_MS.)
 *
 * MIROIR : l'aperçu seul est inversé, en CSS (.camera-feed, 2026-12-23) ; la
 * photo (et la photo de secours, lue dans la source) reste à l'endroit. Les
 * décos ne sont pas inversées : même place à l'écran et sur la photo.
 */
export interface CameraStats {
  recvFps: number;
  paintFps: number;
  dropFps: number;
  koPerFrame: number;
  mbPerSec: number;
  /** Durée moyenne de `createImageBitmap` + peinture, en ms (USB). */
  decodeMs: number;
  /** Âge moyen d'une image au moment où elle s'affiche, en ms (USB). */
  lagMs: number;
}

/** Résultat d'une prise de vue. */
export interface ShotResult {
  /** Image prête pour composeBundle : à l'endroit, recadrée. */
  source: HTMLCanvasElement;
  /** Vrai si la photo vient de l'aperçu (déclenchement échoué). */
  fallback: boolean;
  /** Erreur du déclenchement, si `fallback`. */
  error: CameraError | null;
  ms: number;
}

@Injectable({ providedIn: 'root' })
export class CameraService {
  /** L'aperçu montre une vraie image. */
  readonly ready = signal(false);
  /** Erreur d'aperçu (bloquante pour l'affichage). */
  readonly error = signal<string | null>(null);
  /** Un déclenchement est en cours. */
  readonly busy = signal(false);
  /** État de l'appareil (connecté, modèle, dernière erreur). */
  readonly status = signal<CameraStatus | null>(null);
  /** Mesures temps réel du flux (panneau de diagnostic). */
  readonly stats = signal<CameraStats | null>(null);
  /** Source de l'aperçu : 'usb' = secours (avertissement affiché). */
  readonly source = signal<CameraSource>('hdmi');
  /** Boîtier HDMI utilisé (libellé + définition), pour l'admin / diagnostic. */
  readonly hdmiInfo = signal<string | null>(null);

  private canvasEl: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private videoEl: HTMLVideoElement | null = null;

  /** Capture active (entre start et stop). */
  private active = false;
  private switching = false;
  /**
   * Aperçu suspendu (galerie plein écran par-dessus) : le <video> est mis en
   * pause, les images USB sont jetées au lieu d'être peintes. Les flux ne sont
   * PAS arrêtés (pas de relance, règle n°3).
   */
  private paused = false;

  // ── HDMI ──
  private stream: MediaStream | null = null;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private probeCtx: CanvasRenderingContext2D | null = null;
  private lastHdmiRetry = -Infinity;
  /** Dernière mesure du test de signal (journal, en cas de bascule USB). */
  private lastProbe = '';
  private lastGoodAt = 0;
  private shutterWaiters: (() => void)[] = [];
  private cameraDoneWaiters: (() => void)[] = [];

  // ── USB (secours) ──
  private usbRunning = false;
  private abort: AbortController | null = null;
  private pendingJpeg: Uint8Array | null = null;
  private pendingAt = 0;
  private streamUrl = '';
  /** Appareil vu absent en secours USB : à son retour, on retente le HDMI. */
  private sawAbsent = false;

  // ── Statistiques ──
  private recvCount = 0;
  private recvBytes = 0;
  private paintCount = 0;
  private dropCount = 0;
  private decodeMsTotal = 0;
  private lagMsTotal = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  private get bridge() {
    return typeof window !== 'undefined' ? window.photobooth : undefined;
  }

  setPaused(on: boolean): void {
    this.paused = on;
    const v = this.videoEl;
    if (v && this.source() === 'hdmi') {
      if (on) v.pause();
      else void v.play().catch(() => {});
    }
    this.lastGoodAt = performance.now(); // galerie ouverte : pas de bascule
  }

  /** Aperçu en direct plein écran (« cover ») ; faux = carte exacte (spéc §1.1). */
  readonly fullScreenPreview = signal(true);

  async refreshStatus(): Promise<CameraStatus | null> {
    try {
      const st = (await this.bridge?.cameraStatus()) ?? null;
      this.status.set(st);
      return st;
    } catch {
      return null;
    }
  }

  /** Ouvre l'aperçu : HDMI dans `videoEl`, ou USB de secours dans `canvasEl`. */
  async start(canvasEl: HTMLCanvasElement, videoEl: HTMLVideoElement): Promise<void> {
    await this.stop();
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext('2d', { alpha: false, desynchronized: true });
    this.videoEl = videoEl;
    this.ready.set(false);
    this.error.set(null);
    if (!this.bridge) {
      this.error.set('Pont Electron absent (lancer via electron/run.sh)');
      return;
    }
    this.active = true;
    this.startStats();
    await this.useSource(this.source());
  }

  /**
   * Change la source de l'aperçu. HDMI indisponible (boîtier absent, refus
   * d'ouverture) → secours USB immédiat.
   */
  async useSource(src: CameraSource): Promise<void> {
    if (this.switching || !this.active) return;
    this.switching = true;
    try {
      this.ready.set(false);
      if (src === 'hdmi') {
        this.stopUsb();
        this.source.set('hdmi');
        if (await this.startHdmi()) return;
        src = 'usb';
      }
      this.stopHdmi();
      this.source.set('usb');
      console.warn("[camera] pas d'image HDMI : aperçu de secours USB");
      if (this.lastProbe) console.warn(`[camera] dernier test HDMI : ${this.lastProbe}`);
      await this.startUsb();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.switching = false;
      void this.refreshStatus();
    }
  }

  // ── HDMI ───────────────────────────────────────────────────────────────────
  private async startHdmi(): Promise<boolean> {
    const v = this.videoEl;
    if (!v) return false;
    // Le processus principal arrête le live view USB s'il tournait.
    await this.bridge!.cameraStart('hdmi');
    const opened = await this.openBox();
    if (!opened) {
      this.hdmiInfo.set(null);
      return false;
    }
    const dev = opened.dev;
    this.stream = opened.stream;
    const track = this.stream.getVideoTracks()[0];
    const st = track.getSettings();
    this.hdmiInfo.set(`${dev.label} · ${st.width}×${st.height} @ ${Math.round(st.frameRate ?? 0)}`);
    // Flux du boîtier interrompu : on retente d'abord le HDMI (au plus une
    // fois par minute), puis secours USB si ça ne repart pas.
    track.addEventListener('ended', () => {
      if (!this.active || this.source() !== 'hdmi') return;
      const now = performance.now();
      const retry = now - this.lastHdmiRetry > 60000;
      console.warn(`[camera] flux HDMI interrompu → ${retry ? 'nouvel essai HDMI' : 'secours USB'}`);
      if (retry) this.lastHdmiRetry = now;
      void this.useSource(retry ? 'hdmi' : 'usb');
    });
    v.muted = true;
    v.srcObject = this.stream;
    try { await v.play(); } catch { /* relancé par setPaused / prochaine image */ }
    this.lastGoodAt = performance.now();
    this.probeTimer = setInterval(() => this.probeHdmi(), PROBE_MS);
    this.countVideoFrames();
    return true;
  }

  /**
   * Trouve et ouvre le boîtier HDMI, en réessayant chaque seconde jusqu'à
   * BOX_WAIT_MS (boîtier en cours de réinitialisation USB, ou pas encore
   * énuméré au démarrage). null = toujours absent / refusé → secours USB.
   */
  private async openBox(): Promise<{ dev: MediaDeviceInfo; stream: MediaStream } | null> {
    const t0 = performance.now();
    let last = '';
    for (let attempt = 1; this.active; attempt++) {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const dev = devs.find(d => d.kind === 'videoinput' && HDMI_LABEL_RE.test(d.label));
      if (dev) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              deviceId: { exact: dev.deviceId },
              width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 },
            },
          });
          if (attempt > 1) console.warn(`[camera] boîtier HDMI ouvert au ${attempt}e essai`);
          return { dev, stream };
        } catch (e) {
          last = `ouverture refusée : ${e}`;
        }
      } else {
        last = `introuvable (${devs.map(d => d.label).join(', ')})`;
      }
      if (performance.now() - t0 > BOX_WAIT_MS) break;
      await new Promise(r => setTimeout(r, 1000));
    }
    console.warn(`[camera] boîtier HDMI ${last}`);
    return null;
  }

  private stopHdmi(): void {
    if (this.probeTimer) clearInterval(this.probeTimer);
    this.probeTimer = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.stream = null;
    if (this.videoEl) this.videoEl.srcObject = null;
  }

  /** Compte les images réellement présentées (diagnostic). */
  private countVideoFrames(): void {
    const v = this.videoEl;
    if (!v || !('requestVideoFrameCallback' in v)) return;
    const cb = () => {
      if (!this.stream || v.srcObject !== this.stream) return;
      this.recvCount++;
      this.paintCount++;
      v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
  }

  /**
   * Attente de la première image HDMI valide (boîtier qui se cale, appareil
   * éteint, câble débranché) : test de signal, puis bascule USB au-delà de
   * HDMI_FALLBACK_MS. Dès qu'une image valide est vue : plus de test (coût,
   * voir PROBE_MS) et arrêt du minuteur.
   */
  private probeHdmi(): void {
    const v = this.videoEl;
    if (!v || this.paused || this.source() !== 'hdmi') return;
    this.lastProbe = `readyState=${v.readyState} ${v.videoWidth}×${v.videoHeight}`;
    if (v.readyState >= 2 && v.videoWidth && this.hasSignal(v)) {
      console.log(`[camera] image HDMI valide après ${Math.round((performance.now() - this.lastGoodAt) / 100) / 10} s`);
      this.ready.set(true);
      this.error.set(null);
      if (this.probeTimer) clearInterval(this.probeTimer);
      this.probeTimer = null;
      return;
    }
    if (performance.now() - this.lastGoodAt > HDMI_FALLBACK_MS) void this.useSource('usb');
  }

  /**
   * Vrai si l'image porte un vrai signal : vignette 32×18, luminance moyenne et
   * écart-type. Le noir uniforme (boîtier non calé) a un écart-type nul ;
   * l'écran « No Video » du boîtier une moyenne ~2/255.
   */
  private hasSignal(src: CanvasImageSource): boolean {
    if (!this.probeCtx) {
      const c = document.createElement('canvas');
      c.width = 32;
      c.height = 18;
      this.probeCtx = c.getContext('2d', { willReadFrequently: true })!;
    }
    const ctx = this.probeCtx;
    ctx.drawImage(src, 0, 0, 32, 18);
    const d = ctx.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    let sum2 = 0;
    for (let i = 0; i < d.length; i += 4) {
      const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      sum += y;
      sum2 += y * y;
    }
    const n = d.length / 4;
    const mean = sum / n;
    const sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
    this.lastProbe += ` moyenne=${mean.toFixed(1)} écart-type=${sd.toFixed(1)}`;
    return mean >= 6 && sd >= 4;
  }

  /**
   * Résout à la fin du déclenchement, au plus tard après `maxMs` (délai mesuré
   * de l'obturation). À appeler AVANT `shoot()`.
   */
  waitShutter(maxMs = SHUTTER_MAX_MS): Promise<void> {
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(t); resolve(); } };
      const t = setTimeout(finish, maxMs);
      this.shutterWaiters.push(finish);
    });
  }

  /**
   * Résolue quand l'appareil a FINI la prise (photo rapatriée par USB, ou
   * échec) — avant le décodage du JPEG. C'est à peu près le moment où le R10
   * retire ses infos de la sortie HDMI (spéc §4) : le flash se cale dessus.
   * À appeler AVANT shoot(). `maxMs` : garde-fou.
   */
  waitCameraDone(maxMs: number): Promise<void> {
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(t); resolve(); } };
      const t = setTimeout(finish, maxMs);
      this.cameraDoneWaiters.push(finish);
    });
  }

  private markCameraDone(): void {
    const w = this.cameraDoneWaiters;
    this.cameraDoneWaiters = [];
    w.forEach(f => f());
  }

  private markShutter(): void {
    const w = this.shutterWaiters;
    this.shutterWaiters = [];
    w.forEach(f => f());
  }

  // ── USB (secours) ──────────────────────────────────────────────────────────
  private async startUsb(): Promise<void> {
    this.sawAbsent = false;
    const info = await this.bridge!.cameraStart('usb');
    this.streamUrl = info.url;
    this.usbRunning = true;
    void this.readStream();
    void this.decodeLoop();
  }

  private stopUsb(): void {
    this.usbRunning = false;
    this.abort?.abort();
    this.abort = null;
    this.pendingJpeg = null;
  }

  /**
   * Lit le flux `multipart/x-mixed-replace` et retient la dernière image reçue
   * (analyseur incrémental basé sur le Content-Length de chaque partie). Le
   * flux reste ouvert pendant un déclenchement (le live view est suspendu puis
   * relancé côté processus principal) ; s'il se termine, on se reconnecte.
   */
  private async readStream(): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    try {
      const res = await fetch(this.streamUrl, { signal: abort.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const hdr = new Uint8Array(512);
      let hdrLen = 0;
      let body: Uint8Array | null = null;
      let bodyLen = 0;
      let bodyPos = 0;

      while (this.usbRunning) {
        const { value, done } = await reader.read();
        if (done) break;
        let off = 0;
        while (off < value.length) {
          if (body) {
            const n = Math.min(bodyLen - bodyPos, value.length - off);
            body.set(value.subarray(off, off + n), bodyPos);
            bodyPos += n;
            off += n;
            if (bodyPos === bodyLen) {
              if (this.pendingJpeg) this.dropCount++;
              this.pendingJpeg = body;
              this.pendingAt = performance.now();
              this.recvCount++;
              this.recvBytes += bodyLen;
              body = null;
            }
            continue;
          }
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
    } catch {
      /* abort ou coupure : traité ci-dessous */
    }
    if (this.usbRunning && this.abort === abort) {
      await new Promise(r => setTimeout(r, 500));
      if (this.usbRunning && this.abort === abort) void this.readStream();
    }
  }

  private async decodeLoop(): Promise<void> {
    let lastStatusCheck = 0;
    while (this.usbRunning) {
      if (this.paused) {
        this.pendingJpeg = null;
        await new Promise(r => setTimeout(r, 100));
        continue;
      }
      const jpeg = this.pendingJpeg;
      if (!jpeg || !this.ctx || !this.canvasEl) {
        // Pas d'image : on surveille l'état de l'appareil (live view arrêté
        // après 3 échecs → l'erreur traduite s'affiche à l'invité).
        const now = performance.now();
        if (now - lastStatusCheck > 2000 && !this.busy()) {
          lastStatusCheck = now;
          const st = await this.refreshStatus();
          // Appareil éteint puis rallumé (veille, coupure) : le secours USB
          // venait sans doute de là → on retente le HDMI.
          if (st && !st.connected) this.sawAbsent = true;
          else if (st?.connected && this.sawAbsent) {
            this.sawAbsent = false;
            console.log('[camera] appareil revenu : nouvel essai HDMI');
            void this.useSource('hdmi');
            break;
          }
          if (st && !st.live && st.lastError && !this.ready()) {
            this.error.set(`${st.lastError.message} — ${st.lastError.hint}`);
          }
        }
        await new Promise(r => requestAnimationFrame(() => r(null)));
        continue;
      }
      const receivedAt = this.pendingAt;
      this.pendingJpeg = null;
      try {
        const t0 = performance.now();
        const bmp = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }));
        if (!this.usbRunning || !this.canvasEl || !this.ctx) { bmp.close(); break; }
        const c = this.canvasEl;
        if (c.width !== bmp.width || c.height !== bmp.height) {
          c.width = bmp.width;
          c.height = bmp.height;
        }
        this.ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const t1 = performance.now();
        this.decodeMsTotal += t1 - t0;
        this.lagMsTotal += t1 - receivedAt;
        this.paintCount++;
        if (!this.ready()) this.ready.set(true);
        if (this.error()) this.error.set(null);
      } catch {
        /* image tronquée : on passe à la suivante */
      }
    }
  }

  // ── Statistiques ───────────────────────────────────────────────────────────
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
    this.active = false;
    this.stopStats();
    this.stats.set(null);
    this.stopHdmi();
    this.stopUsb();
    this.canvasEl = null;
    this.ctx = null;
    this.videoEl = null;
    this.ready.set(false);
    await this.bridge?.cameraStop();
  }

  // ── Prise de vue ───────────────────────────────────────────────────────────
  /**
   * Copie une zone de la source dans un canvas neuf, à l'endroit (aucun
   * miroir, aucune rotation).
   */
  private orient(src: CanvasImageSource, sx: number, sy: number, w: number, h: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, sx, sy, w, h, 0, 0, w, h);
    return canvas;
  }

  /** Photo de secours : image courante de l'aperçu (HDMI : centre 3:2). */
  captureFrame(): HTMLCanvasElement | null {
    if (!this.ready()) return null;
    if (this.source() === 'hdmi') {
      const v = this.videoEl;
      if (!v || !v.videoWidth || !v.videoHeight) return null;
      const w = v.videoWidth;
      const h = v.videoHeight;
      const cw = w / h > 1.52 ? Math.round(h * 1.5) : w;
      return this.orient(v, (w - cw) >> 1, 0, cw, h);
    }
    const c = this.canvasEl;
    if (!c || !c.width || !c.height) return null;
    return this.orient(c, 0, 0, c.width, c.height);
  }

  /**
   * Déclenche l'appareil. Toujours une image en retour si l'aperçu tourne :
   * la vraie photo 24 MP, ou à défaut la photo de secours avec l'erreur.
   * La photo de secours est figée AVANT le déclenchement (l'aperçu noircit à
   * l'obturation, et le live view USB de secours est suspendu pendant la prise).
   */
  async shoot(): Promise<ShotResult | null> {
    const t0 = performance.now();
    const fallbackFrame = this.captureFrame();
    const bridge = this.bridge;
    this.busy.set(true);
    try {
      if (!bridge) throw new Error('Pont Electron absent');
      const r = await bridge.cameraCapture().finally(() => this.markCameraDone());
      if (r.ok) {
        const bmp = await createImageBitmap(new Blob([r.jpeg as BlobPart], { type: 'image/jpeg' }));
        const source = this.orient(bmp, 0, 0, bmp.width, bmp.height);
        bmp.close();
        return { source, fallback: false, error: null, ms: performance.now() - t0 };
      }
      if (!fallbackFrame) return null;
      return { source: fallbackFrame, fallback: true, error: r.error, ms: performance.now() - t0 };
    } catch (e) {
      if (!fallbackFrame) return null;
      const msg = e instanceof Error ? e.message : String(e);
      return {
        source: fallbackFrame, fallback: true, ms: performance.now() - t0,
        error: { code: 'other', message: 'Erreur appareil photo', hint: msg },
      };
    } finally {
      this.markShutter();
      this.markCameraDone(); // pont absent : ne pas faire attendre le flash
      this.busy.set(false);
      void this.refreshStatus();
    }
  }

  /** Photo test (admin) : déclenche, renvoie une URL d'aperçu, n'enregistre rien. */
  async testCapture(): Promise<{
    ok: boolean; ms: number; width: number; height: number;
    url: string | null; error: CameraError | null;
  }> {
    const bridge = this.bridge;
    if (!bridge) {
      return { ok: false, ms: 0, width: 0, height: 0, url: null,
        error: { code: 'other', message: 'Pont Electron absent', hint: 'Lancer via electron/run.sh' } };
    }
    this.busy.set(true);
    try {
      const r = await bridge.cameraCapture();
      if (!r.ok) return { ok: false, ms: 0, width: 0, height: 0, url: null, error: r.error };
      const blob = new Blob([r.jpeg as BlobPart], { type: 'image/jpeg' });
      const bmp = await createImageBitmap(blob);
      const out = { ok: true, ms: r.ms, width: bmp.width, height: bmp.height,
        url: URL.createObjectURL(blob), error: null };
      bmp.close();
      return out;
    } finally {
      this.markShutter();
      this.busy.set(false);
    }
  }
}
