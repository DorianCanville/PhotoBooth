import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type { ComposedPhoto } from './compositing.service';

export interface Photo {
  id: string;
  filename: string;
  filenameRaw?: string;
  /** Miniature 4:3 ~480 px de la version décorée (absente sur les anciennes photos). */
  filenameThumb?: string;
  createdAt: string;
  printed: boolean;
}

@Injectable({ providedIn: 'root' })
export class StorageService {
  // Chemin RELATIF : en prod le backend sert aussi le front (même origine) ; en dev
  // `ng serve` proxifie /api vers :3000 (proxy.conf.json). Évite les images
  // cross-origin qui « tachent » le canvas et font échouer la ré-édition.
  private readonly apiBase = '/api';

  constructor(private http: HttpClient) {}

  async getPhotos(): Promise<Photo[]> {
    return firstValueFrom(this.http.get<Photo[]>(`${this.apiBase}/photos`));
  }

  /** Envoi multipart (Blob JPEG bruts, sans base64) : parts `deco`, `raw`, `thumb`. */
  async savePhoto(photo: ComposedPhoto): Promise<Photo> {
    const form = new FormData();
    form.append('deco', photo.deco, 'deco.jpg');
    form.append('raw', photo.raw, 'raw.jpg');
    form.append('thumb', photo.thumb, 'thumb.jpg');
    return firstValueFrom(this.http.post<Photo>(`${this.apiBase}/photos`, form));
  }

  async deletePhoto(id: string): Promise<void> {
    await firstValueFrom(this.http.delete(`${this.apiBase}/photos/${id}`));
  }

  getPhotoUrl(filename: string): string {
    // Photos served by backend as static or via route
    return `${this.apiBase}/photos/file/${filename}`;
  }

  async getSettings(): Promise<Record<string, unknown>> {
    return firstValueFrom(this.http.get<Record<string, unknown>>(`${this.apiBase}/settings`));
  }

  async saveSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    return firstValueFrom(this.http.put<Record<string, unknown>>(`${this.apiBase}/settings`, patch));
  }

  async print(photoId: string, variant: 'deco' | 'raw' = 'deco'): Promise<{ ok: boolean; jobId?: string; jobInfo?: string }> {
    return firstValueFrom(
      this.http.post<{ ok: boolean; jobId?: string; jobInfo?: string }>(`${this.apiBase}/print`, { photoId, variant })
    );
  }

  async getPrintStatus(): Promise<PrinterStatus> {
    return firstValueFrom(this.http.get<PrinterStatus>(`${this.apiBase}/print/status`));
  }

  /** Annule tous les jobs et réactive la file (admin). */
  async resetPrinter(): Promise<{ ok: boolean; status?: PrinterStatus }> {
    return firstValueFrom(this.http.post<{ ok: boolean; status?: PrinterStatus }>(`${this.apiBase}/print/reset`, {}));
  }
}

export interface PrinterStatus {
  printer: string;
  state: 'idle' | 'printing' | 'stopped' | 'unknown';
  reason: string;
  accepting: boolean;
  jobs: { id: string; user?: string; size?: string; date?: string }[];
}
