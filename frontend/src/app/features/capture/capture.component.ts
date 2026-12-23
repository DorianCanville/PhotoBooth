import {
  Component, AfterViewInit, OnDestroy,
  ViewChild, ElementRef, signal, computed, effect, untracked, inject, output, input
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { CameraService, ShotResult } from '../../core/services/camera.service';
import { AudioService } from '../../core/services/audio.service';
import { CompositingService, ComposedPhoto } from '../../core/services/compositing.service';
import { PrintWatchService } from '../../core/services/print-watch.service';
import { StorageService, Photo, CameraError } from '../../core/services/storage.service';
import { DecorationService } from '../../core/services/decoration.service';
import { DecorationLayerComponent } from './decoration-layer.component';

export type CaptureMode = 'single' | 'burst';

/** Une prise en attente de décision (revue). */
interface CapturedItem {
  bundle: ComposedPhoto;
  /** URL objet de la version décorée, affichée en revue (révoquée à la sortie). */
  previewUrl: string;
  /** Renseigné dès que la photo est sauvegardée (évite un double enregistrement au 2e essai). */
  saved?: Photo;
}

const TIMER_PRESETS = [3, 5, 10];
const BURST_COUNT = 4;
// Flash (spéc §4) : blanc tenu jusqu’à l’arrivée de la photo, borné.
const FLASH_MIN_MS = 800;
const FLASH_MAX_MS = 3000;
const FLASH_TAIL_MS = 250;

@Component({
  selector: 'app-capture',
  standalone: true,
  imports: [CommonModule, DecorationLayerComponent],
  templateUrl: './capture.component.html',
  styleUrl: './capture.component.scss',
})
export class CaptureComponent implements AfterViewInit, OnDestroy {
  @ViewChild('videoEl') videoElRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('hdmiEl') hdmiElRef!: ElementRef<HTMLVideoElement>;

  camera = inject(CameraService);
  audio = inject(AudioService);
  compositing = inject(CompositingService);
  storage = inject(StorageService);
  printWatch = inject(PrintWatchService);
  decoService = inject(DecorationService);

  /** Photo count for gallery badge — passed from app */
  photoCount = input(0);

  openGallery = output<void>();
  openAdmin = output<void>();
  /** Nombre de photos venant d'être sauvegardées (met à jour le compteur galerie). */
  photosSaved = output<number>();

  readonly timerPresets = TIMER_PRESETS;
  readonly captureModes: CaptureMode[] = ['single', 'burst'];
  readonly burstDots = [0, 1, 2, 3];

  captureMode = signal<CaptureMode>('single');
  /** Déco officielle possible ? Jamais en rafale ×4 (photomaton, spéc §4) —
   *  sauf pendant l'édition d'une déco. */
  readonly decoAllowed = computed(() =>
    this.captureMode() === 'single' || !!this.decoService.editing());
  /** Aperçu en carte exacte (spéc §1.1) : réglage, ou édition d'une déco. */
  readonly exactPreview = computed(() =>
    !this.camera.fullScreenPreview() || !!this.decoService.editing());
  timerSeconds = signal(5);
  /** Échec du déclenchement Canon : la revue montre la photo de secours (prise
   *  depuis l'aperçu) et ce message reste visible jusqu'à fermeture (§12.5). */
  shotError = signal<CameraError | null>(null);

  phase = signal<'preview' | 'countdown' | 'capturing' | 'review'>('preview');
  countdownN = signal(0);
  burstIdx = signal(0);
  /** Flash d'écran : blanc ('on') jusqu'à l'obturation, puis fondu ('fade'). */
  flash = signal<'off' | 'on' | 'fade'>('off');

  capturedPhotos = signal<CapturedItem[]>([]);

  /** Garde de l'écran de revue : sauvegarde/impression en cours (anti double-tap). */
  saving = signal(false);
  /** Quel bouton a déclenché la sauvegarde (pour n'animer que celui-là). */
  savingMode = signal<'keep' | 'print' | null>(null);
  /** Libellé de l'étape en cours sur le bouton (« Enregistrement… » / « Impression… »). */
  savingLabel = signal('');
  /** Message d'avertissement affiché après retour à l'aperçu ou en revue (erreur d'impression, etc.). */
  notice = signal<string | null>(null);
  private noticeTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      if (this.storage.keyLost()) {
        untracked(() => this.showNotice('Clé USB retirée : les photos sont maintenant enregistrées sur le PC.'));
      }
    });
  }

  async ngAfterViewInit(): Promise<void> {
    // Réglage d'aperçu (plein écran / carte exacte) avant d'ouvrir le flux.
    let s: Record<string, unknown> = {};
    try {
      s = await this.storage.getSettings();
      this.camera.fullScreenPreview.set(s['previewFullScreen'] !== false);
    } catch { /* réglages illisibles : plein écran, volumes par défaut */ }
    this.audio.init(s);
    void this.camera.start(this.videoElRef.nativeElement, this.hdmiElRef.nativeElement);
  }

  ngOnDestroy(): void {
    this.camera.stop();
    this.stopHold();
    this.revokeCaptured(this.capturedPhotos());
    clearTimeout(this.noticeTimer);
  }

  private showNotice(msg: string, ms = 7000): void {
    this.notice.set(msg);
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.notice.set(null), ms);
  }

  // ── Gestion des prises (URL objet à révoquer pour ne pas fuiter la mémoire) ──
  private revokeCaptured(items: CapturedItem[]): void {
    for (const it of items) URL.revokeObjectURL(it.previewUrl);
  }
  private setCaptured(items: CapturedItem[]): void {
    this.revokeCaptured(this.capturedPhotos());
    this.capturedPhotos.set(items);
  }
  private makeItem(bundle: ComposedPhoto): CapturedItem {
    return { bundle, previewUrl: URL.createObjectURL(bundle.deco) };
  }

  async triggerCapture(): Promise<void> {
    if (this.phase() !== 'preview') return;
    this.phase.set('countdown');

    // Chiffre et bip partent ENSEMBLE : N affiché = bip de N (spéc §4bis).
    let remaining = this.timerSeconds();
    const show = () => {
      this.countdownN.set(remaining);
      if (remaining > 0) this.audio.countdownBeep(remaining);
    };
    show();

    // Déclenchement à la FIN du décompte (spéc §4, révisée le 2026-12-06) :
    // avec l'aperçu HDMI, l'obturation suit l'ordre de ~0,3-0,5 s seulement,
    // pendant le flash. (Avant : départ sur le « 1 » pour compenser ~1 s de
    // délai du live view USB.)
    await new Promise<void>(resolve => {
      const tick = setInterval(() => {
        remaining--;
        show();
        if (remaining <= 0) { clearInterval(tick); resolve(); }
      }, 1000);
    });
    this.phase.set('capturing');

    try {
      if (this.captureMode() === 'single') {
        await this.captureSingle();
      } else {
        await this.captureBurst();
      }
    } catch (e) {
      // Encodage/compositing en échec : on ne reste pas bloqué en « capturing ».
      console.error('[Capture] échec de la prise :', e);
      this.burstIdx.set(0);
      this.phase.set('preview');
      this.showNotice('La prise a échoué, réessaie.');
      return;
    }

    // Aucune image (flux indisponible) : retour à l'aperçu plutôt qu'une revue vide.
    if (this.capturedPhotos().length === 0) {
      this.phase.set('preview');
      return;
    }
    this.phase.set('review');
  }

  /**
   * Une prise : déclenchement réel du Canon (24 MP), ou photo de secours depuis
   * l'aperçu si l'appareil échoue — l'invité a toujours sa photo (§13.3).
   * FLASH (spéc §4, révisé le 2026-12-10) : écran blanc dès l'ordre, tenu
   * jusqu'à la fin de la prise par l'appareil (photo rapatriée, avant décodage ;
   * 0,8 s min, 3 s max) + 250 ms, puis fondu
   * 0,3 s. Pendant toute la prise, le R10 incruste ses infos (vitesse,
   * ouverture, cadre AF) sur sa sortie HDMI : le blanc les cache.
   */
  private async shootOne(): Promise<ShotResult | null> {
    this.flash.set('on');
    const t0 = performance.now();
    const shutter = this.camera.waitShutter(); // AVANT shoot() : ne rien rater
    const cameraDone = this.camera.waitCameraDone(FLASH_MAX_MS);
    const shotP = this.camera.shoot();
    await shutter;
    this.audio.shutterClick();
    const sleep = (ms: number) => new Promise(r => setTimeout(r, Math.max(0, ms)));
    await cameraDone;
    await sleep(FLASH_MIN_MS - (performance.now() - t0));
    await sleep(FLASH_TAIL_MS);
    this.flash.set('fade');
    setTimeout(() => { if (this.flash() === 'fade') this.flash.set('off'); }, 320);
    const shot: ShotResult | null = await shotP;
    if (shot?.fallback && shot.error) this.shotError.set(shot.error);
    return shot;
  }

  private async captureSingle(): Promise<void> {
    const shot = await this.shootOne();
    if (!shot) return;
    const bundle = await this.compositing.composeBundle(shot.source, this.decoService.getActiveDecos());
    this.setCaptured([this.makeItem(bundle)]);
  }

  /**
   * Rafale = PHOTOMATON (spéc §4, 2026-12-10) : 4 prises, SANS décoration,
   * assemblées en une carte 2×2. Chaque prise est aussitôt réduite à sa case
   * (pas 4 canvas 24 MP en mémoire) et encodée telle quelle pour le dossier
   * d'export (`extras`). Une seule photo en revue, en galerie et à l'impression.
   */
  private async captureBurst(): Promise<void> {
    const cells: (HTMLCanvasElement | null)[] = [];
    const originals: Promise<Blob>[] = [];
    for (let i = 0; i < BURST_COUNT; i++) {
      this.burstIdx.set(i + 1);
      if (i > 0) {
        // L'intervalle suit la durée réelle du déclenchement : le décompte ne
        // commence qu'une fois la photo précédente rapatriée.
        for (let n = 2; n > 0; n--) {
          this.countdownN.set(n);
          this.audio.countdownBeep(n);
          await new Promise(r => setTimeout(r, 900));
        }
        this.countdownN.set(0);
      }
      let cell: HTMLCanvasElement | null = null;
      try {
        const shot = await this.shootOne();
        if (shot) {
          cell = this.compositing.toMontageCell(shot.source);
          originals.push(this.compositing.encodeRaw(shot.source));
        }
      } catch (e) {
        console.error('[Capture] rafale : image ignorée', e);
      }
      cells.push(cell);
    }
    this.burstIdx.set(0);
    if (cells.every(c => !c)) { this.setCaptured([]); return; }
    const montage = this.compositing.composeMontage(cells);
    const bundle = await this.compositing.composeBundle(montage, []);
    bundle.page = true;
    bundle.extras = (await Promise.allSettled(originals))
      .flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
    this.setCaptured([this.makeItem(bundle)]);
  }

  /**
   * « Garder » (print=false) ou « Garder & imprimer » (print=true).
   * 1) sauvegarde chaque prise (idempotent : une prise déjà sauvegardée n'est pas
   *    renvoyée si on réessaie après un échec partiel) ;
   * 2) si demandé, imprime la version DÉCORÉE de chaque photo sauvegardée.
   *    Chaque appel vérifie l'état de l'imprimante avant d'empiler et refuse si
   *    la file est saturée ou bloquée (electron/printer.js) : on s'arrête au
   *    premier refus, avec le message CUPS réel.
   * Une erreur d'impression ne fait jamais perdre la photo : elle est déjà
   * enregistrée, on revient à l'aperçu avec un message.
   */
  async keep(print = false): Promise<void> {
    if (this.saving()) return;
    const items = this.capturedPhotos();
    if (items.length === 0) return;

    this.saving.set(true);
    this.savingMode.set(print ? 'print' : 'keep');
    this.notice.set(null);
    let newlySaved = 0;
    try {
      this.savingLabel.set('Enregistrement…');
      for (const it of items) {
        if (it.saved) continue;
        try {
          it.saved = await this.storage.savePhoto(it.bundle);
          newlySaved++;
        } catch (e) {
          console.error('[Capture] sauvegarde échouée :', e);
          if (newlySaved > 0) this.photosSaved.emit(newlySaved);
          this.showNotice("Enregistrement impossible — réessaie. Tes photos sont toujours là.");
          return; // on reste en revue, rien n'est perdu
        }
      }
      if (newlySaved > 0) this.photosSaved.emit(newlySaved);

      let sent = 0;
      let printErr: string | null = null;
      let lastJobId: string | null | undefined;
      if (print) {
        this.savingLabel.set('Impression…');
        try {
          for (const it of items) {
            const r = await this.storage.print(it.saved!, 'deco');
            lastJobId = r.jobId;
            sent++;
          }
        } catch (e) {
          printErr = e instanceof Error ? e.message : String(e);
          console.error('[Capture] impression refusée :', e);
        }
      }

      this.resetToPreview();
      // Surveille la file quelques secondes (imprimante bloquée, travaux empilés…).
      if (print && sent > 0) void this.printWatch.watch(lastJobId);
      if (printErr) {
        this.showNotice(
          (items.length > 1 ? `${sent}/${items.length} tirage(s) envoyé(s). ` : 'Photo enregistrée, mais non imprimée. ')
          + `${printErr} — relance depuis la galerie.`,
          10000,
        );
      }
    } finally {
      this.saving.set(false);
      this.savingMode.set(null);
      this.savingLabel.set('');
    }
  }

  retakeAll(): void {
    if (this.saving()) return;
    this.resetToPreview();
  }

  resetToPreview(): void {
    this.setCaptured([]);
    this.shotError.set(null);
    // Invité suivant : la déco officielle facultative est de nouveau affichée.
    this.decoService.resetGuestChoice();
    this.phase.set('preview');
  }

  explainUsbFallback(): void {
    this.showNotice("Aperçu de secours par USB : aucune image HDMI. Vérifier le câble HDMI et que l'appareil est en mode photo, puis ⚙ → Appareil photo → « Revenir au HDMI ».", 10000);
  }

  // ── Édition d'une déco : barre du bas (spéc §6) ─────────────────────────────
  // Indispensable aux grands cadres : leurs poignées sortent de l'écran.
  private holdTimer?: ReturnType<typeof setTimeout>;
  private readonly stopHold = (): void => {
    clearTimeout(this.holdTimer);
    window.removeEventListener('pointerup', this.stopHold);
    window.removeEventListener('pointercancel', this.stopHold);
  };

  /** Un pas à l'appui, puis répétition tant que le doigt reste posé.
   *  L'écriture sur disque n'a lieu qu'à « Terminer » (settings.json est lourd). */
  hold(kind: 'scale' | 'rotate', dir: 1 | -1): void {
    this.stopHold();
    const step = () => {
      const d = this.decoService.editing();
      if (!d) { this.stopHold(); return; }
      this.decoService.patchOfficial(d.id, kind === 'scale'
        ? { scale: Math.max(0.15, Math.min(8, d.scale * (dir > 0 ? 1.01 : 1 / 1.01))) }
        : { rotate: Math.round(d.rotate) + dir });
    };
    step();
    const repeat = () => { step(); this.holdTimer = setTimeout(repeat, 60); };
    this.holdTimer = setTimeout(repeat, 350);
    window.addEventListener('pointerup', this.stopHold);
    window.addEventListener('pointercancel', this.stopHold);
  }

  centerDeco(): void {
    const d = this.decoService.editing();
    if (d) this.decoService.patchOfficial(d.id, { x: 50, y: 50, rotate: 0 });
  }

  finishEdit(): void {
    this.stopHold();
    this.decoService.stopEdit().catch(e => {
      console.error('[Capture] enregistrement de la déco échoué :', e);
      this.showNotice("La position de la décoration n'a pas pu être enregistrée.");
    });
  }
}
