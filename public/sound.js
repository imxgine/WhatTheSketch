// Every sound is synthesized, so there are no audio files to download.
let ctx = null, muted = false;
try { muted = localStorage.getItem('wts-muted') === '1'; } catch { /* private mode */ }

// Browsers only allow audio after the player has clicked or typed something.
const unlock = () => {
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  if (!Audio) return;
  ctx ??= new Audio();
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
};
for (const type of ['pointerdown', 'pointerup', 'keydown']) addEventListener(type, unlock, { capture: true });

function note(freq, at = 0, length = 0.15, { type = 'triangle', volume = 0.16, to = freq } = {}) {
  const t = ctx.currentTime + at, osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + length);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length + 0.02);
}
const run = (freqs, gap, length, options) => freqs.forEach((f, i) => note(f, i * gap, length, options));

const SOUNDS = {
  join: () => note(420, 0, 0.12, { to: 640, volume: 0.1 }),
  leave: () => note(420, 0, 0.16, { to: 260, volume: 0.1 }),
  yourTurn: () => run([659, 880, 659, 880], 0.11, 0.16),
  start: () => run([392, 587], 0.12, 0.2),
  hint: () => note(1175, 0, 0.18, { type: 'sine', volume: 0.1 }),
  tick: () => note(900, 0, 0.05, { type: 'square', volume: 0.035 }),
  close: () => run([440, 494, 440], 0.08, 0.1),
  correct: () => run([523, 659, 784, 1047], 0.07, 0.22),
  otherCorrect: () => run([784, 988], 0.07, 0.13, { volume: 0.08 }),
  allGuessed: () => run([523, 659, 784], 0, 0.5, { volume: 0.09 }),
  timeUp: () => run([392, 330, 262], 0.16, 0.26),
  win: () => {
    run([523, 659, 784], 0.13, 0.18);
    for (const f of [523, 659, 784, 1047]) note(f, 0.42, 0.9, { volume: 0.08 });
  },
  fill: () => note(260, 0, 0.14, { type: 'sine', to: 90, volume: 0.13 }),
  clear: () => note(700, 0, 0.2, { type: 'sine', to: 150, volume: 0.08 }),
};
export function play(name) {
  if (!muted && ctx?.state === 'running') SOUNDS[name]();
}
export const isMuted = () => muted;
export function toggleMute() {
  muted = !muted;
  try { localStorage.setItem('wts-muted', muted ? '1' : '0'); } catch { /* private mode */ }
}
