import { Component, inject, signal, input, output, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DecorationService, OfficialDeco } from '../../core/services/decoration.service';
import { CompositingService, Decoration } from '../../core/services/compositing.service';

type EditorTab = 'stickers' | 'image';

@Component({
  selector: 'app-official-editor',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './official-editor.component.html',
  styleUrl: './official-editor.component.scss',
})
export class OfficialEditorComponent implements OnChanges {
  decoService = inject(DecorationService);
  compositing = inject(CompositingService);

  current = input<OfficialDeco | null>(null);

  save = output<OfficialDeco>();
  remove = output<void>();
  close = output<void>();

  tab = signal<EditorTab>('stickers');
  draft = signal<Decoration | null>(null);

  ngOnChanges(): void {
    const cur = this.current();
    this.draft.set(cur ? { ...cur } : null);
    if (cur?.kind === 'image') {
      this.tab.set('image');
    } else {
      this.tab.set('stickers');
    }
  }

  stickerUrl(d: Decoration): string | null {
    const s = this.decoService.findSticker(d.stickerId ?? '');
    return s?.dataUrl ?? null;
  }

  draftLabel(): string {
    const d = this.draft();
    if (!d) return '';
    if (d.kind === 'sticker') return this.decoService.findSticker(d.stickerId ?? '')?.label ?? 'Sticker';
    return 'Image importée';
  }

  pickSticker(id: string): void {
    this.compositing.cacheImage(id, this.decoService.findSticker(id)?.dataUrl ?? '');
    this.draft.set({ id: 'official', kind: 'sticker', stickerId: id, x: 50, y: 20, scale: 1, rotate: 0 });
  }

  onImageFile(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      const id = `official-img-${Date.now()}`;
      await this.compositing.cacheImage(id, dataUrl);
      this.draft.set({ id: 'official', kind: 'image', sourceId: id, imageUrl: dataUrl, x: 50, y: 20, scale: 1, rotate: 0 });
    };
    reader.readAsDataURL(file);
  }

  clearDraft(): void { this.draft.set(null); }

  onSave(): void {
    const d = this.draft();
    if (!d) return;
    this.save.emit({ ...d, id: 'official', enabled: true });
  }
}
