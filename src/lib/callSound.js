/**
 * Call sounds, made with Web Audio so there is no file to load at ring time.
 *
 *  - ringtone: incoming call. Two short bursts, a pause, repeat — and a
 *    vibration on phones that allow it (Android).
 *  - ringback: outgoing call once their phone is ringing — the "tuut … tuut"
 *    the caller hears.
 *
 * Browsers only let a page make sound after the person has touched it once,
 * so unlockAudio() is wired to the first tap/click/key anywhere in the app.
 * A call that arrives before any touch rings silently (the screen and the
 * phone notification still show it).
 */

let ctx = null;

function audioCtx() {
  if (typeof window === 'undefined') return null;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    try {
      ctx = new AC();
    } catch {
      return null;
    }
  }
  return ctx;
}

export function unlockAudio() {
  const c = audioCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}

let unlockWired = false;
export function wireAudioUnlock() {
  if (unlockWired || typeof window === 'undefined') return;
  unlockWired = true;
  const handler = () => unlockAudio();
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
    window.addEventListener(ev, handler, { passive: true, capture: true }),
  );
}

function tone(c, freqs, start, duration, volume) {
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.02);
  gain.gain.setValueAtTime(volume, start + duration - 0.03);
  gain.gain.linearRampToValueAtTime(0, start + duration);
  gain.connect(c.destination);
  freqs.forEach((f) => {
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = f;
    osc.connect(gain);
    osc.start(start);
    osc.stop(start + duration);
  });
}

/** Patterns, in seconds: [offset, duration] pairs inside one cycle. */
export const PATTERNS = {
  ringtone: {
    cycle: 2.6,
    beeps: [
      [0, 0.35],
      [0.5, 0.35],
    ],
    freqs: [784, 1046],
    volume: 0.18,
    vibrate: [400, 200, 400],
  },
  ringback: { cycle: 3.0, beeps: [[0, 1.0]], freqs: [425], volume: 0.08, vibrate: null },
};

/**
 * Start a looping pattern. Returns stop(). Safe to call when audio is not
 * available: it then only vibrates (or does nothing).
 */
export function startLoop(kind) {
  const p = PATTERNS[kind];
  if (!p) return () => {};
  const c = audioCtx();
  let stopped = false;
  let timer = null;

  const play = () => {
    if (stopped) return;
    if (c && c.state === 'running') {
      const t0 = c.currentTime + 0.05;
      p.beeps.forEach(([off, dur]) => tone(c, p.freqs, t0 + off, dur, p.volume));
    }
    if (p.vibrate && typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(p.vibrate);
      } catch {
        /* not allowed */
      }
    }
    timer = setTimeout(play, p.cycle * 1000);
  };
  if (c && c.state === 'suspended') c.resume().catch(() => {});
  play();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(0);
      } catch {
        /* ignore */
      }
    }
  };
}

/** Short "call ended" double beep. */
export function playEndTone() {
  const c = audioCtx();
  if (!c || c.state !== 'running') return;
  const t0 = c.currentTime + 0.02;
  tone(c, [480], t0, 0.18, 0.1);
  tone(c, [480], t0 + 0.28, 0.18, 0.1);
}
