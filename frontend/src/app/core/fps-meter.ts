// Compteur FPS minimal, activé uniquement par `?fps=1` (voir main.ts).
// Coût quasi nul : une boucle rAF qui incrémente un entier ; le texte est écrit
// directement dans le DOM ~2×/s (pas de signal, pas de détection de changement).
export function startFpsMeter(): void {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText =
    'position:fixed;top:6px;left:6px;z-index:2147483647;pointer-events:none;' +
    'padding:3px 8px;border-radius:6px;background:rgba(0,0,0,0.7);color:#7CFC8A;' +
    'font:600 13px/1.2 ui-monospace,monospace;';
  el.textContent = 'FPS …';
  document.body.appendChild(el);

  let frames = 0;
  let worst = 0; // plus longue frame de la fenêtre (ms) : révèle les saccades
  let last = performance.now();
  let windowStart = last;

  const tick = (now: number) => {
    frames++;
    const dt = now - last;
    if (dt > worst) worst = dt;
    last = now;
    if (now - windowStart >= 500) {
      const fps = (frames * 1000) / (now - windowStart);
      el.textContent = `${fps.toFixed(0)} fps · max ${worst.toFixed(0)} ms`;
      frames = 0;
      worst = 0;
      windowStart = now;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
