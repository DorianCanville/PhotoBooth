import {
  Component, ElementRef, ViewChild, inject, signal, computed, OnInit, AfterViewInit, OnDestroy
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { DecorationService } from '../../core/services/decoration.service';
import { CompositingService } from '../../core/services/compositing.service';
import { Decoration } from '../../core/services/compositing.service';

/**
 * Calque des décorations officielles (spéc §6, refondu le 2026-12-10 : plus de
 * stickers, plusieurs décos possibles). Les affiche si elles sont actives ; en
 * MODE ADMIN seulement, chacune se déplace / pivote / redimensionne
 * (enregistré au relâcher).
 */
@Component({
  selector: 'app-decoration-layer',
  standalone: true,
  imports: [CommonModule],
  template: `
<div #container class="deco-layer" (pointerdown)="onLayerDown($event)">
  @for (d of decos(); track d.id) {
    <div
      class="deco-item"
      [class.selected]="canMove() && selectedId() === d.id"
      [class.locked]="!canMove()"
      [style.left.%]="d.x"
      [style.top.%]="d.y"
      [style.transform]="itemTransform(d)"
      (pointerdown)="onDecoDown($event, d)"
    >
      @if (imageUrl(d); as url) {
        <img [src]="url" class="deco-img" [style.width.px]="baseSize() * d.scale" />
      }
      @if (canMove() && selectedId() === d.id) {
        <div class="deco-handles">
          <span class="rotate-line"></span>
          <div class="handle handle-rotate" (pointerdown)="onRotateDown($event, d)">⟳</div>
          <div class="handle handle-scale" (pointerdown)="onScaleDown($event, d)">↘</div>
        </div>
      }
    </div>
  }
</div>`,
  styleUrl: './decoration-layer.component.scss',
})
export class DecorationLayerComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('container') containerRef!: ElementRef<HTMLDivElement>;

  decoService = inject(DecorationService);
  compositing = inject(CompositingService);

  private stageWidth = signal(1920);
  private resizeObs?: ResizeObserver;

  baseSize = computed(() => this.stageWidth() * 0.22);
  /** Déco sélectionnée (mode admin) : poignées pivoter / agrandir. */
  selectedId = signal<string | null>(null);

  /** Décos à afficher : les officielles si actives (en admin : toujours, pour
   *  les placer). Même règle on/off pour toutes (spéc §6). */
  decos = computed(() =>
    this.decoService.officialActive() || this.decoService.adminUnlocked()
      ? this.decoService.officialDecos() : []);
  canMove = computed(() => this.decoService.adminUnlocked());

  ngOnInit(): void {
    void this.decoService.loadFromStorage();
  }

  ngAfterViewInit(): void {
    const el = this.containerRef.nativeElement;
    const measure = () => this.stageWidth.set(el.getBoundingClientRect().width || 1920);
    measure();
    this.resizeObs = new ResizeObserver(measure);
    this.resizeObs.observe(el);
  }

  ngOnDestroy(): void {
    this.stopActiveDrag?.();
    this.resizeObs?.disconnect();
  }

  itemTransform(deco: Decoration): string {
    return `translate(-50%, -50%) rotate(${deco.rotate}deg)`;
  }

  // Appelé depuis le template : cacheImage() est idempotent (un seul chargement
  // par id/source), donc pas de décodages répétés pendant que l'image charge.
  imageUrl(deco: Decoration): string | null {
    const key = deco.sourceId ?? deco.id;
    const cached = this.compositing.getCached(key);
    if (cached) return cached.src;
    if (deco.imageUrl) {
      this.compositing.cacheImage(key, deco.imageUrl);
      return deco.imageUrl;
    }
    return null;
  }

  onLayerDown(e: PointerEvent): void {
    if ((e.target as HTMLElement).classList.contains('deco-layer')) {
      this.selectedId.set(null);
    }
  }

  // ── Suivi de geste commun (déplacer / pivoter / redimensionner) ───────────────
  // - pointermove coalescé via requestAnimationFrame : UNE mise à jour de signal
  //   par frame (le tactile émet souvent bien plus d'événements que d'images) ;
  // - nettoyage sur pointerup ET pointercancel (geste volé par le navigateur,
  //   perte de focus…) sinon les écouteurs `window` restent accrochés ;
  // - seul le pointeur qui a commencé le geste est suivi (multi-touch).
  private stopActiveDrag?: () => void;

  private trackDrag(
    e: PointerEvent,
    id: string,
    compute: (ev: PointerEvent) => Partial<Decoration>,
  ): void {
    this.stopActiveDrag?.(); // sécurité : un seul geste à la fois
    const pointerId = e.pointerId;
    let latest: PointerEvent | null = null;
    let raf = 0;

    const flush = () => {
      raf = 0;
      if (latest) {
        const ev = latest;
        latest = null;
        this.decoService.patchOfficial(id, compute(ev));
      }
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      latest = ev;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const end = (ev?: PointerEvent) => {
      if (ev && ev.pointerId !== pointerId) return;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      flush(); // applique la toute dernière position avant de valider
      void this.decoService.persist();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      this.stopActiveDrag = undefined;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    this.stopActiveDrag = () => end();
  }

  // ── Déplacer (admin) ─────────────────────────────────────────────────────
  onDecoDown(e: PointerEvent, d: Decoration): void {
    if (!this.canMove()) return; // invité : la déco ne capte rien
    e.stopPropagation();
    e.preventDefault();
    this.selectedId.set(d.id);
    if ((e.target as HTMLElement).dataset['handle']) return;

    const rect = this.containerRef.nativeElement.getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY;
    const startPosX = d.x, startPosY = d.y;

    this.trackDrag(e, d.id, ev => ({
      x: Math.max(0, Math.min(100, startPosX + ((ev.clientX - startX) / rect.width) * 100)),
      y: Math.max(0, Math.min(100, startPosY + ((ev.clientY - startY) / rect.height) * 100)),
    }));
  }

  // ── Pivoter (admin) ──────────────────────────────────────────────────────
  onRotateDown(e: PointerEvent, d: Decoration): void {
    e.stopPropagation();
    e.preventDefault();
    const el = (e.currentTarget as HTMLElement).closest('.deco-item') as HTMLElement;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const startAngle = Math.atan2(e.clientY - cy, e.clientX - cx) * (180 / Math.PI);
    const startRot = d.rotate;

    this.trackDrag(e, d.id, ev => {
      const a = Math.atan2(ev.clientY - cy, ev.clientX - cx) * (180 / Math.PI);
      return { rotate: startRot + (a - startAngle) };
    });
  }

  // ── Redimensionner (admin, glisser horizontal) ───────────────────────────
  onScaleDown(e: PointerEvent, d: Decoration): void {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const startScale = d.scale;

    this.trackDrag(e, d.id, ev => ({
      scale: Math.max(0.15, Math.min(8, startScale + (ev.clientX - startX) / 150)),
    }));
  }
}
