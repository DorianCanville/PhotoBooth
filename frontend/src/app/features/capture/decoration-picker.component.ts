import { Component, signal, inject, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DecorationService, CustomSticker } from '../../core/services/decoration.service';
import { CompositingService } from '../../core/services/compositing.service';

type PickerTab = 'stickers';

@Component({
  selector: 'app-decoration-picker',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './decoration-picker.component.html',
  styleUrl: './decoration-picker.component.scss',
})
export class DecorationPickerComponent {
  decoService = inject(DecorationService);
  compositing = inject(CompositingService);

  close = output<void>();
  importSticker = output<{ label: string; dataUrl: string }>();
  editSticker = output<CustomSticker>();
  openOfficial = output<void>();

  tab = signal<PickerTab>('stickers');

  get adminUnlocked(): boolean { return this.decoService.adminUnlocked(); }

  // ── Stickers ────────────────────────────────────────────────────────────────
  addSticker(s: CustomSticker): void {
    this.compositing.cacheImage(s.id, s.dataUrl);
    this.decoService.add({
      kind: 'sticker',
      stickerId: s.id,
      x: s.defaultX ?? 50,
      y: s.defaultY ?? 50,
      scale: s.defaultScale ?? 1,
      rotate: s.defaultRotate ?? 0,
      locked: !!s.lockedPosition,
    });
    this.close.emit();
  }

  onStickerFile(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const label = file.name.replace(/\.[^.]+$/, '').slice(0, 30) || 'Custom';
      this.importSticker.emit({ label, dataUrl: reader.result as string });
    };
    reader.readAsDataURL(file);
    (event.target as HTMLInputElement).value = '';
  }

  deleteSticker(id: string): void {
    this.decoService.removeCustomSticker(id);
  }

  // ── Footer ──────────────────────────────────────────────────────────────────
  clearAllDecos(): void {
    this.decoService.clear();
  }

  get hasAnyUserDeco(): boolean { return this.decoService.decorations().length > 0; }
}
