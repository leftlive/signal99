/**
 * Web Audio synth for SIGNAL-99 pager beeps and key clicks.
 * Pure functions for pattern generation, testable without a browser.
 * AudioContext created lazily on first user gesture.
 */

export interface BeepPattern {
  frequency: number;
  beepCount: number;
  onDuration: number; // milliseconds
  offDuration: number; // milliseconds
}

export interface ClickPattern {
  frequency: number;
  duration: number; // milliseconds
}

/** Urgency code to beep pattern mapping. */
export const BEEP_PATTERNS: Record<string, BeepPattern> = {
  "911": {
    frequency: 2400,
    beepCount: 3,
    onDuration: 120,
    offDuration: 80,
  },
  "404": {
    frequency: 2800,
    beepCount: 2,
    onDuration: 120,
    offDuration: 120,
  },
  "200": {
    frequency: 2000,
    beepCount: 2,
    onDuration: 70,
    offDuration: 100,
  },
  "001": {
    frequency: 2000,
    beepCount: 1,
    onDuration: 150,
    offDuration: 0, // no gap after single beep
  },
};

/** Key press click pattern. */
export const CLICK_PATTERN: ClickPattern = {
  frequency: 3500,
  duration: 20,
};

let audioContext: AudioContext | null = null;
let isMuted = false;

/**
 * Get or create the shared AudioContext.
 * Created lazily on first user gesture to comply with autoplay policy.
 */
function getAudioContext(): AudioContext {
  if (!audioContext) {
    if (typeof window === "undefined") {
      throw new Error("AudioContext is not available in this environment");
    }
    audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
  }
  return audioContext;
}

/**
 * Play a beep pattern for the given urgency code.
 * Uses a square wave oscillator.
 */
export function beep(code: string): void {
  if (isMuted || !BEEP_PATTERNS[code]) {
    return;
  }

  const ctx = getAudioContext();
  const pattern = BEEP_PATTERNS[code];

  // Resume context if suspended (required by some browsers after autoplay policy)
  if (ctx.state === "suspended") {
    ctx.resume();
  }

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "square";
  osc.frequency.value = pattern.frequency;
  osc.connect(gain);
  gain.connect(ctx.destination);

  const now = ctx.currentTime;
  gain.gain.setValueAtTime(0.3, now); // 30% volume to avoid harshness

  let currentTime = now;

  // Schedule the beep pattern
  for (let i = 0; i < pattern.beepCount; i++) {
    // Beep on
    gain.gain.setValueAtTime(0.3, currentTime);
    currentTime += pattern.onDuration / 1000;

    // Beep off (or final rest if last beep)
    gain.gain.setValueAtTime(0, currentTime);
    if (i < pattern.beepCount - 1 || pattern.offDuration > 0) {
      currentTime += (pattern.offDuration || 0) / 1000;
    }
  }

  osc.start(now);
  osc.stop(currentTime);
}

/**
 * Play a key press click.
 */
export function click(): void {
  if (isMuted) {
    return;
  }

  const ctx = getAudioContext();

  // Resume context if suspended
  if (ctx.state === "suspended") {
    ctx.resume();
  }

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "square";
  osc.frequency.value = CLICK_PATTERN.frequency;
  osc.connect(gain);
  gain.connect(ctx.destination);

  const now = ctx.currentTime;
  const duration = CLICK_PATTERN.duration / 1000;

  gain.gain.setValueAtTime(0.2, now); // 20% volume for clicks
  gain.gain.setValueAtTime(0, now + duration);

  osc.start(now);
  osc.stop(now + duration);
}

/**
 * Mute or unmute all beeps and clicks.
 */
export function setMuted(muted: boolean): void {
  isMuted = muted;
}

/**
 * Check if audio is muted.
 */
export function isMutedState(): boolean {
  return isMuted;
}
