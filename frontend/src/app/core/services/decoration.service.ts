import { Injectable, signal, computed, inject } from '@angular/core';
import { StorageService } from './storage.service';
import { Decoration, CompositingService } from './compositing.service';

/**
 * Décorations officielles — les SEULES décorations de la borne (spéc §6) :
 * plus aucun sticker, l'invité ne pose rien lui-même. Depuis le 2026-12-10,
 * l'admin peut en mettre PLUSIEURS (images), chacune placée à sa façon, mais
 * une seule règle d'affichage pour toutes : obligatoires, ou au choix de
 * l'invité (bouton rond du bas, toutes ensemble).
 */
@Injectable({ providedIn: 'root' })
export class DecorationService {
  private storage = inject(StorageService);
  private compositing = inject(CompositingService);

  officialDecos = signal<Decoration[]>([]);
  /** Obligatoires : toujours affichées, l'invité n'a pas de bouton. */
  mandatory = signal(false);

  /** Choix de l'invité (décos facultatives) : affichées ou non. Revient à
   *  « oui » après chaque prise (`resetGuestChoice`). */
  guestShowsOfficial = signal(true);

  /** Les décos sont-elles affichées (et donc sur la photo) en ce moment ? */
  readonly officialActive = computed(() =>
    this.officialDecos().length > 0 && (this.mandatory() || this.guestShowsOfficial()));

  /** L'invité peut-il les activer / désactiver ? */
  readonly guestCanToggle = computed(() =>
    this.officialDecos().length > 0 && !this.mandatory());

  // ── Édition d'UNE déco (spéc §6, 2026-12-23) ────────────────────────────────
  /** Seule déco modifiable sur l'aperçu ; null = rien n'est déplaçable. */
  editingId = signal<string | null>(null);
  readonly editing = computed(() =>
    this.officialDecos().find(d => d.id === this.editingId()) ?? null);

  private loaded?: Promise<void>;

  /** Charge les décos depuis settings.json (une fois ; `force` pour relire). */
  loadFromStorage(force = false): Promise<void> {
    if (!this.loaded || force) this.loaded = this.doLoad();
    return this.loaded;
  }

  private async doLoad(): Promise<void> {
    try {
      const s = await this.storage.getSettings();
      type Raw = Partial<Decoration> & { kind?: string; mandatory?: boolean };
      let list = s['officialDecos'] as Raw[] | undefined;
      let mandatory = s['officialDecoMandatory'] as boolean | undefined;
      // Reprise de l'ancien format (une seule déco `officialDeco`).
      if (!Array.isArray(list)) {
        const old = s['officialDeco'] as Raw | null | undefined;
        list = old ? [old] : [];
        mandatory ??= !!old?.mandatory;
      }
      // Seules les images sont rendables (texte et stickers retirés).
      const decos: Decoration[] = list
        .filter(r => r && r.kind === 'image' && r.imageUrl)
        .map((r, i) => ({
          id: r.id && r.id !== 'official' ? r.id : `official-${i}`,
          kind: 'image' as const,
          sourceId: r.sourceId ?? `official-img-${i}`,
          imageUrl: r.imageUrl,
          x: r.x ?? 50, y: r.y ?? 50, scale: r.scale ?? 1, rotate: r.rotate ?? 0,
        }));
      decos.forEach(d => this.compositing.cacheImage(d.sourceId!, d.imageUrl!));
      this.officialDecos.set(decos);
      this.mandatory.set(!!mandatory);
    } catch { /* réglages pas encore disponibles */ }
  }

  startEdit(id: string): void { this.editingId.set(id); }

  /** « Terminer » : enregistre et reverrouille toutes les décos. */
  async stopEdit(): Promise<void> {
    this.editingId.set(null);
    await this.persist();
  }

  // ── Invité ───────────────────────────────────────────────────────────────
  toggleGuest(): void { this.guestShowsOfficial.update(v => !v); }
  resetGuestChoice(): void { this.guestShowsOfficial.set(true); }

  /** Décorations à incruster dans la photo (vide si elles ne sont pas affichées). */
  getActiveDecos(): Decoration[] {
    return this.officialActive() ? this.officialDecos() : [];
  }

  // ── Admin ────────────────────────────────────────────────────────────────
  /** Ajoute une image officielle : centrée, taille par défaut (à placer ensuite).
   *  Légèrement décalée si d'autres existent, pour ne pas les empiler. */
  async addOfficialImage(dataUrl: string): Promise<void> {
    const stamp = Date.now();
    const sourceId = `official-img-${stamp}`;
    await this.compositing.cacheImage(sourceId, dataUrl);
    const n = this.officialDecos().length;
    const off = (n % 5) * 6;
    this.officialDecos.update(list => [...list, {
      id: `official-${stamp}`, kind: 'image', sourceId, imageUrl: dataUrl,
      x: 50 + off, y: 50 + off, scale: 1, rotate: 0,
    }]);
    await this.persist();
  }

  async removeOfficial(id: string): Promise<void> {
    this.officialDecos.update(list => list.filter(d => d.id !== id));
    await this.persist();
  }

  async setMandatory(mandatory: boolean): Promise<void> {
    this.mandatory.set(mandatory);
    await this.persist();
  }

  /** Patch en mémoire pendant un glisser admin ; persist() au relâcher. */
  patchOfficial(id: string, patch: Partial<Decoration>): void {
    this.officialDecos.update(list => list.map(d => d.id === id ? { ...d, ...patch } : d));
  }

  async persist(): Promise<void> {
    await this.storage.saveSettings({
      officialDecos: this.officialDecos(),
      officialDecoMandatory: this.mandatory(),
      officialDeco: null, // ancien format : repris dans officialDecos
    });
  }
}
