import { Injectable, signal } from '@angular/core';

/** Volume par défaut, en % (= le niveau d'avant le réglage). */
const DEFAULT_VOLUME = 50;

/**
 * Sons de la borne (spéc §4bis) : bip du décompte et déclencheur, chacun avec
 * son volume (Réglages → Son).
 */
@Injectable({ providedIn: 'root' })
export class AudioService {
  readonly countdownVolume = signal(DEFAULT_VOLUME);
  readonly shutterVolume = signal(DEFAULT_VOLUME);
  private ctx: AudioContext | null = null;

  private get audioCtx(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' });
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  /** Volumes enregistrés + sortie son ouverte dès le démarrage de la borne. */
  init(settings: Record<string, unknown>): void {
    const pct = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : DEFAULT_VOLUME;
    this.countdownVolume.set(pct(settings['volumeCountdown']));
    this.shutterVolume.set(pct(settings['volumeShutter']));
    this.keepAwake();
  }

  /**
   * Garde la sortie HDMI éveillée : au repos, PipeWire la met en veille et le
   * premier bip arrive en retard ou se perd. Signal constant inaudible (−100 dB),
   * mais pas nul : Chromium coupe aussi une sortie strictement silencieuse.
   */
  private keepAwake(): void {
    if (this.ctx) return;
    try {
      const ctx = this.audioCtx;
      const s = ctx.createConstantSource();
      s.offset.value = 0.00001;
      s.connect(ctx.destination);
      s.start();
    } catch { /* pas de sortie son : la borne marche sans */ }
  }

  /** % → gain. Courbe carrée (l'oreille n'est pas linéaire) ; 50 % = `base`. */
  private gain(volume: number, base: number): number {
    return base * 4 * (volume / 100) ** 2;
  }

  private beep(freq: number, dur: number, base: number): void {
    const vol = this.gain(this.countdownVolume(), base);
    if (vol <= 0) return;
    try {
      const ctx = this.audioCtx;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      o.type = 'sine';
      o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(vol, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(vol / 1000, ctx.currentTime + dur);
      o.start(); o.stop(ctx.currentTime + dur);
    } catch { /* noop */ }
  }

  shutterClick(): void {
    const vol = this.gain(this.shutterVolume(), 0.18);
    if (vol <= 0) return;
    try {
      const ctx = this.audioCtx;
      const t = ctx.currentTime;
      const buf = ctx.createBuffer(1, 44100 * 0.08, 44100);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = vol;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 2400;
      src.connect(f); f.connect(g); g.connect(ctx.destination);
      src.start(t);
    } catch { /* noop */ }
  }

  /** Bip du chiffre `n`, à lancer AU MOMENT où il s'affiche. */
  countdownBeep(n: number): void {
    if (n <= 3) this.beep(880, 0.06, 0.15);
    else this.beep(660, 0.05, 0.1);
  }
}
