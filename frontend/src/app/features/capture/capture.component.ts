import {
  Component, AfterViewInit, OnDestroy,
  ViewChild, ElementRef, signal, inject, output, input
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { CameraService, LensMode } from '../../core/services/camera.service';
import { AudioService } from '../../core/services/audio.service';
import { CompositingService, ComposedPhoto } from '../../core/services/compositing.service';
import { PrintWatchService } from '../../core/services/print-watch.service';
import { StorageService, Photo } from '../../core/services/storage.service';
import { DecorationService, OfficialDeco, CustomSticker } from '../../core/services/decoration.service';
import { DecorationLayerComponent } from './decoration-layer.component';
import { DecorationPickerComponent } from './decoration-picker.component';
import { PinModalComponent } from './pin-modal.component';
import { OfficialEditorComponent } from './official-editor.component';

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
const BURST_INTERVAL_MS = 2000;
const LENS_ZOOM: Record<LensMode, number> = { normal: 1, wide: 1 };

@Component({
  selector: 'app-capture',
  standalone: true,
  imports: [CommonModule, DecorationLayerComponent, DecorationPickerComponent, PinModalComponent, OfficialEditorComponent],
  templateUrl: './capture.component.html',
  styleUrl: './capture.component.scss',
})
export class CaptureComponent implements AfterViewInit, OnDestroy {
  @ViewChild('videoEl') videoElRef!: ElementRef<HTMLVideoElement>;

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
  readonly lensModes: LensMode[] = ['normal', 'wide'];
  readonly captureModes: CaptureMode[] = ['single', 'burst'];
  readonly burstDots = [0, 1, 2, 3];

  lens = signal<LensMode>('normal');
  captureMode = signal<CaptureMode>('single');
  timerSeconds = signal(5);
  controlsCollapsed = signal(false);

  phase = signal<'preview' | 'countdown' | 'capturing' | 'review'>('preview');
  countdownN = signal(0);
  burstIdx = signal(0);
  showFlash = signal(false);
  showPicker = signal(false);

  // Admin / official / sticker-draft state (picker is the admin surface)
  pinOpen = signal(false);
  pinPurpose = signal<'unlock' | 'official'>('unlock');
  officialEditorOpen = signal(false);

  capturedPhotos = signal<CapturedItem[]>([]);
  /** Rafale : index de la photo agrandie en revue (null = grille 2×2). */
  zoomIdx = signal<number | null>(null);

  /** Garde de l'écran de revue : sauvegarde/impression en cours (anti double-tap). */
  saving = signal(false);
  /** Quel bouton a déclenché la sauvegarde (pour n'animer que celui-là). */
  savingMode = signal<'keep' | 'print' | null>(null);
  /** Libellé de l'étape en cours sur le bouton (« Enregistrement… » / « Impression… »). */
  savingLabel = signal('');
  /** Message d'avertissement affiché après retour à l'aperçu ou en revue (erreur d'impression, etc.). */
  notice = signal<string | null>(null);
  private noticeTimer?: ReturnType<typeof setTimeout>;

  async ngAfterViewInit(): Promise<void> {
    // Applique la rotation par objectif définie en admin avant d'ouvrir le flux.
    try {
      const s = await this.storage.getSettings();
      const lr = s['lensRotation'] as Partial<Record<LensMode, number>> | undefined;
      if (lr) this.camera.setLensRotation(lr);
    } catch { /* backend indisponible : on garde les valeurs par défaut */ }
    this.camera.start(this.videoElRef.nativeElement, this.lens());
  }

  ngOnDestroy(): void {
    this.camera.stop();
    this.revokeCaptured(this.capturedPhotos());
    clearTimeout(this.noticeTimer);
  }

  changeLens(l: LensMode): void {
    // Ignoré si c'est déjà l'objectif actif ou si une (ré)ouverture de flux est
    // en cours : on évite les stop/start empilés qui bloquent libcamera.
    if (l === this.lens() || this.camera.busy()) return;
    this.lens.set(l);
    this.camera.start(this.videoElRef.nativeElement, l);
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
    this.zoomIdx.set(null);
    this.capturedPhotos.set(items);
  }
  private makeItem(bundle: ComposedPhoto): CapturedItem {
    return { bundle, previewUrl: URL.createObjectURL(bundle.deco) };
  }

  async triggerCapture(): Promise<void> {
    if (this.phase() !== 'preview') return;
    this.showPicker.set(false);
    this.phase.set('countdown');

    let remaining = this.timerSeconds();
    this.countdownN.set(remaining);

    await new Promise<void>(resolve => {
      const tick = setInterval(() => {
        this.audio.countdownBeep(remaining);
        remaining--;
        this.countdownN.set(remaining);
        if (remaining <= 0) { clearInterval(tick); resolve(); }
      }, 1000);
    });

    this.countdownN.set(0);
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

  private async captureSingle(): Promise<void> {
    // Capture directement depuis le flux live : pas de bascule de résolution
    // (qui bloquerait le pipeline libcamera CSI — voir CameraService.start).
    const frame = this.camera.captureFrame(LENS_ZOOM[this.lens()]);
    if (!frame) return;
    this.doFlash();
    await new Promise(r => setTimeout(r, 100));
    const allDecos = this.decoService.getAllDecos(true);
    const bundle = await this.compositing.composeBundle(frame, allDecos);
    this.setCaptured([this.makeItem(bundle)]);
  }

  private async captureBurst(): Promise<void> {
    const photos: CapturedItem[] = [];
    const allDecos = this.decoService.getAllDecos(true);

    for (let i = 0; i < BURST_COUNT; i++) {
      this.burstIdx.set(i + 1);
      if (i > 0) {
        for (let n = 2; n > 0; n--) {
          this.countdownN.set(n);
          this.audio.beep(880, 0.06);
          await new Promise(r => setTimeout(r, 900));
        }
        this.countdownN.set(0);
      }
      const frame = this.camera.captureFrame(LENS_ZOOM[this.lens()]);
      if (!frame) continue;
      this.doFlash();
      await new Promise(r => setTimeout(r, 120));
      try {
        const bundle = await this.compositing.composeBundle(frame, allDecos);
        photos.push(this.makeItem(bundle));
      } catch (e) {
        console.error('[Capture] rafale : image ignorée', e);
      }
      await new Promise(r => setTimeout(r, 300));
    }
    this.setCaptured(photos);
    this.burstIdx.set(0);
  }

  private doFlash(): void {
    this.audio.shutterClick();
    this.showFlash.set(true);
    setTimeout(() => this.showFlash.set(false), 200);
  }

  /**
   * « Garder » (print=false) ou « Garder & imprimer » (print=true).
   * 1) sauvegarde chaque prise (idempotent : une prise déjà sauvegardée n'est pas
   *    renvoyée si on réessaie après un échec partiel) ;
   * 2) si demandé, imprime la version DÉCORÉE de chaque photo sauvegardée.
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
          this.showNotice("Enregistrement impossible — vérifie le serveur puis réessaie. Tes photos sont toujours là.");
          return; // on reste en revue, rien n'est perdu
        }
      }
      if (newlySaved > 0) this.photosSaved.emit(newlySaved);

      let printFailed = 0;
      let lastJobId: string | undefined;
      if (print) {
        this.savingLabel.set('Impression…');
        for (const it of items) {
          try {
            const r = await this.storage.print(it.saved!.id, 'deco');
            lastJobId = r.jobId;
          } catch (e) {
            printFailed++;
            console.error('[Capture] impression échouée :', e);
          }
        }
      }

      this.resetToPreview();
      // Surveille la file quelques secondes (imprimante arrêtée, jobs empilés…).
      if (print && printFailed < items.length) void this.printWatch.watch(lastJobId);
      if (printFailed > 0) {
        this.showNotice(
          printFailed === items.length
            ? "Photo enregistrée, mais l'impression a échoué. Tu peux la relancer depuis la galerie."
            : `Photos enregistrées, mais ${printFailed} impression(s) ont échoué. Relance-les depuis la galerie.`,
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
    this.decoService.clear();
    this.phase.set('preview');
  }

  // ── Admin unlock ────────────────────────────────────────────────────────────
  toggleAdmin(): void {
    if (this.decoService.adminUnlocked()) {
      this.decoService.lockAdmin();
    } else {
      this.pinPurpose.set('unlock');
      this.pinOpen.set(true);
    }
  }

  onPinSuccess(): void {
    this.pinOpen.set(false);
    if (this.pinPurpose() === 'official') this.officialEditorOpen.set(true);
  }

  // ── Official decoration ───────────────────────────────────────────────────────
  onOpenOfficial(): void {
    this.showPicker.set(false);
    if (this.decoService.adminUnlocked()) {
      this.officialEditorOpen.set(true);
    } else {
      this.pinPurpose.set('official');
      this.pinOpen.set(true);
    }
  }

  saveOfficial(od: OfficialDeco): void {
    this.decoService.setOfficialDeco(od);
    this.officialEditorOpen.set(false);
  }

  removeOfficial(): void {
    this.decoService.setOfficialDeco(null);
    this.officialEditorOpen.set(false);
  }

  toggleOfficial(): void {
    const cur = this.decoService.officialDeco();
    if (cur) this.decoService.setOfficialDeco({ ...cur, enabled: !cur.enabled });
  }

  // ── Admin sticker placement draft ─────────────────────────────────────────────
  onImportSticker(payload: { label: string; dataUrl: string }): void {
    this.showPicker.set(false);
    const img = new Image();
    img.onload = () => {
      const id = `cs-${Date.now()}`;
      this.compositing.cacheImage(id, payload.dataUrl);
      this.decoService.draftSticker.set({
        id, label: payload.label, dataUrl: payload.dataUrl,
        aspect: img.naturalWidth / img.naturalHeight,
        x: 50, y: 50, scale: 1, rotate: 0, lockedPosition: false,
      });
    };
    img.src = payload.dataUrl;
  }

  onEditSticker(s: CustomSticker): void {
    this.showPicker.set(false);
    this.compositing.cacheImage(s.id, s.dataUrl);
    this.decoService.draftSticker.set({
      id: s.id, label: s.label, dataUrl: s.dataUrl, aspect: s.aspect,
      x: s.defaultX ?? 50, y: s.defaultY ?? 50, scale: s.defaultScale ?? 1, rotate: s.defaultRotate ?? 0,
      lockedPosition: !!s.lockedPosition, editId: s.id,
    });
  }

  toggleDraftLock(): void {
    const d = this.decoService.draftSticker();
    if (d) this.decoService.updateDraftSticker({ lockedPosition: !d.lockedPosition });
  }

  validateDraft(): void {
    const d = this.decoService.draftSticker();
    if (!d) return;
    const sticker: Omit<CustomSticker, 'id'> & { id?: string } = {
      id: d.id, label: d.label, dataUrl: d.dataUrl, aspect: d.aspect,
      defaultX: d.x, defaultY: d.y, defaultScale: d.scale, defaultRotate: d.rotate,
      lockedPosition: d.lockedPosition,
    };
    if (d.editId) {
      this.decoService.updateCustomSticker(d.editId, sticker);
    } else {
      this.decoService.addCustomSticker(sticker);
    }
    this.decoService.draftSticker.set(null);
  }

  cancelDraft(): void {
    this.decoService.draftSticker.set(null);
  }
}
