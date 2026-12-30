/**
 * Toque sintetizado via Web Audio (sem arquivo): dois beeps curtos a cada 2 s. O navegador
 * pode bloquear som antes da primeira interação; o aviso VISUAL é a garantia, o som é reforço.
 * Devolve a função que para o toque.
 */
export function tocarCampainha(): () => void {
  const AudioCtx =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return () => {};
  const ctx = new AudioCtx();
  const beep = (quando: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, quando);
    gain.gain.exponentialRampToValueAtTime(0.15, quando + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, quando + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start(quando);
    osc.stop(quando + 0.4);
  };
  const tocar = () => {
    beep(ctx.currentTime);
    beep(ctx.currentTime + 0.45);
  };
  tocar();
  const intervalo = setInterval(tocar, 2000);
  return () => {
    clearInterval(intervalo);
    void ctx.close().catch(() => {});
  };
}
