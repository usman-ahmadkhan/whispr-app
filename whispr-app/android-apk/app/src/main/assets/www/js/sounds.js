/**
 * Whispr Sound Effects (Web Audio API)
 * Generates subtle WhatsApp-like pop and chime sounds with zero external audio files.
 */
(function (global) {
  'use strict';

  let audioCtx = null;

  function getCtx() {
    if (!audioCtx) {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freqStart, freqEnd, duration, gainPeak) {
    const ctx = getCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freqStart, now);
      osc.frequency.exponentialRampToValueAtTime(freqEnd, now + duration);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch (_) {
      // Ignore autoplay restrictions before user gesture
    }
  }

  global.WhisprSounds = {
    enabled: true,
    sent() {
      if (!this.enabled) return;
      playTone(540, 780, 0.08, 0.05);
    },
    received() {
      if (!this.enabled) return;
      playTone(620, 880, 0.09, 0.07);
      setTimeout(() => playTone(880, 1040, 0.11, 0.06), 75);
    },
    nudge() {
      if (!this.enabled) return;
      playTone(440, 660, 0.12, 0.08);
      setTimeout(() => playTone(660, 880, 0.16, 0.08), 110);
    }
  };
})(window);
