import { describe, expect, it } from 'vitest';
import { detectPitch, detectPitchMPM } from '../src/audio/AudioEngine';
import {
  BUILTIN_PRESETS,
  clampCents,
  createAllEnabledNotes,
  createZeroOffsets,
  findNearestEnabledMidi,
  formatNoteName,
  frequencyToCentsError,
  frequencyToNearestMidi,
  getEffectiveEnabledNotes,
  getEffectiveOffsetCents,
  midiToTargetFrequency,
} from '../src/audio/temperaments';

describe('temperaments & pitch math', () => {
  const equal = BUILTIN_PRESETS.find((p) => p.id === 'builtin-12tet')!;
  const just = BUILTIN_PRESETS.find((p) => p.id === 'builtin-just')!;

  it('computes exact A4 = 440 Hz and A4 = 415 Hz in 12-TET', () => {
    expect(midiToTargetFrequency(69, 440, equal, 'C')).toBeCloseTo(440, 5);
    expect(midiToTargetFrequency(69, 415, equal, 'C')).toBeCloseTo(415, 5);
    expect(midiToTargetFrequency(57, 440, equal, 'C')).toBeCloseTo(220, 5);
  });

  it('transposes key-dependent temperaments relative to rootNote', () => {
    // In Just Intonation rooted at C, E (pc 4) is -13.7 cents
    expect(getEffectiveOffsetCents(4, just, 'C')).toBeCloseTo(-13.7, 1);

    // In Just Intonation rooted at D (pc 2), F# (pc 6) is the major third -> -13.7 cents
    expect(getEffectiveOffsetCents(6, just, 'D')).toBeCloseTo(-13.7, 1);
    // And D itself (pc 2) is 0.0 cents
    expect(getEffectiveOffsetCents(2, just, 'D')).toBeCloseTo(0.0, 1);
  });

  it('applies cent offsets to target frequency accurately', () => {
    // E4 (midi 64) in 12-TET is ~329.628 Hz; in Just C (-13.7c) it is ~327.03 Hz (5/4 * C4)
    const e4Equal = midiToTargetFrequency(64, 440, equal, 'C');
    const e4Just = midiToTargetFrequency(64, 440, just, 'C');
    const diffCents = frequencyToCentsError(e4Just, e4Equal);
    expect(diffCents).toBeCloseTo(-13.7, 1);
  });

  it('maps frequencies to nearest MIDI note and clamps cents', () => {
    expect(frequencyToNearestMidi(440, 440)).toBe(69);
    expect(frequencyToNearestMidi(261.63, 440)).toBe(60);
    expect(clampCents(75.4)).toBe(50);
    expect(clampCents(-62.1)).toBe(-50);
    expect(clampCents(-13.68)).toBe(-13.7);
  });

  it('formats sharp and flat note names properly', () => {
    expect(formatNoteName(1, false)).toBe('C#');
    expect(formatNoteName(1, true)).toBe('Db');
    expect(formatNoteName(10, true)).toBe('Bb');
  });

  it('filters and snaps to enabled notes only', () => {
    const enabled = createAllEnabledNotes();
    // Standard guitar pitch classes: E, A, D, G, B
    enabled['C'] = false;
    enabled['C#'] = false;
    enabled['D#'] = false;
    enabled['F'] = false;
    enabled['F#'] = false;
    enabled['G#'] = false;
    enabled['A#'] = false;

    const guitarPreset = {
      id: 'custom-guitar',
      name: 'Guitar',
      isBuiltIn: false,
      isKeyDependent: false,
      defaultRoot: 'C' as const,
      pinned: true,
      offsets: createZeroOffsets(),
      enabledNotes: enabled,
    };

    const enabledByPc = getEffectiveEnabledNotes(guitarPreset, 'C');
    // 70 cents flat of E2 (midi 40) -> floatMidi 39.3 -> normally D#2 (39), should snap to E2 (40)
    expect(findNearestEnabledMidi(39.3, enabledByPc)).toBe(40);
    // 60 cents sharp of A2 (midi 45) -> floatMidi 45.6 -> normally A#2 (46), should snap to A2 (45)
    expect(findNearestEnabledMidi(45.6, enabledByPc)).toBe(45);
  });

  it('applies James Taylor acoustic guitar preset offsets including Low E2 vs High E4', () => {
    const jt = BUILTIN_PRESETS.find((p) => p.id === 'builtin-jt-acoustic')!;
    const e2Equal = midiToTargetFrequency(40, 440, equal, 'C');
    const e2Jt = midiToTargetFrequency(40, 440, jt, 'C');
    expect(frequencyToCentsError(e2Jt, e2Equal)).toBeCloseTo(-12, 1);

    const e4Equal = midiToTargetFrequency(64, 440, equal, 'C');
    const e4Jt = midiToTargetFrequency(64, 440, jt, 'C');
    expect(frequencyToCentsError(e4Jt, e4Equal)).toBeCloseTo(-3, 1);

    const g3Equal = midiToTargetFrequency(55, 440, equal, 'C');
    const g3Jt = midiToTargetFrequency(55, 440, jt, 'C');
    expect(frequencyToCentsError(g3Jt, g3Equal)).toBeCloseTo(-4, 1);
  });

  it('detects E2, E3, and E4 accurately at both 44100 Hz and 48000 Hz with harmonics and DC offset', () => {
    for (const sr of [44100, 48000]) {
      for (const targetHz of [82.4069, 164.8138, 329.6276]) {
        const buf = new Float32Array(4096);
        for (let i = 0; i < buf.length; i++) {
          const t = i / sr;
          // Fundamental + strong 2nd & 3rd harmonics + DC offset
          buf[i] =
            0.05 +
            0.6 * Math.sin(2 * Math.PI * targetHz * t) +
            0.35 * Math.sin(2 * Math.PI * targetHz * 2 * t + 0.3) +
            0.2 * Math.sin(2 * Math.PI * targetHz * 3 * t + 0.7);
        }
        const { hz, clarity } = detectPitchMPM(buf, sr);
        expect(clarity).toBeGreaterThan(0.95);
        expect(Math.abs(frequencyToCentsError(hz, targetHz))).toBeLessThan(0.2);
      }
    }
  });

  it('tracks amplified guitar accurately in a loud room (0 dB SNR) and with weak fundamental', () => {
    const sr = 48000;

    // Deterministic PRNG for reproducible loud-room pink/white noise
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    const makeRoomNoise = (len: number, amp: number) => {
      const out = new Float32Array(len);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = rand();
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        out[i] = (b0 + b1 + b2 + white * 0.18) * amp;
      }
      return out;
    };

    // 1. Weak-fundamental amplified Low E2 (82.4069 Hz) in loud room noise (~0 dB SNR)
    {
      const targetHz = 82.4069;
      const noise = makeRoomNoise(4096, 1.0);
      const sig = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) {
        const t = i / sr;
        // Amp speaker rolls off fundamental (0.12) while 2nd/3rd/4th/5th harmonics dominate
        sig[i] =
          0.12 * Math.sin(2 * Math.PI * targetHz * t) +
          0.65 * Math.sin(2 * Math.PI * targetHz * 2 * t + 0.2) +
          0.5 * Math.sin(2 * Math.PI * targetHz * 3 * t + 0.5) +
          0.35 * Math.sin(2 * Math.PI * targetHz * 4 * t + 0.9) +
          0.22 * Math.sin(2 * Math.PI * targetHz * 5 * t + 1.1);
      }
      // Scale noise to match signal RMS (0 dB SNR!)
      const rmsOf = (a: Float32Array) =>
        Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
      const scale = rmsOf(sig) / rmsOf(noise);
      const mixed = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) mixed[i] = sig[i] + noise[i] * scale;

      const { hz, clarity } = detectPitch(mixed, sr);
      expect(clarity).toBeGreaterThan(0.28);
      expect(Math.abs(frequencyToCentsError(hz, targetHz))).toBeLessThan(1.0);
    }

    // 2. Clean pure sine wave (440 Hz) — must not pick subharmonic 220 Hz
    {
      const buf = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) {
        buf[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
      }
      const { hz, clarity } = detectPitch(buf, sr);
      expect(clarity).toBeGreaterThan(0.5);
      expect(Math.abs(frequencyToCentsError(hz, 440))).toBeLessThan(0.1);
    }

    // 3. Nearest (louder) instrument wins over quieter background instrument
    {
      const nearHz = 207.6523; // G#3
      const farHz = 130.8128; // C3
      const buf = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) {
        const t = i / sr;
        const near =
          0.6 * Math.sin(2 * Math.PI * nearHz * t) +
          0.4 * Math.sin(2 * Math.PI * nearHz * 2 * t) +
          0.25 * Math.sin(2 * Math.PI * nearHz * 3 * t);
        const far =
          0.22 * Math.sin(2 * Math.PI * farHz * t) +
          0.15 * Math.sin(2 * Math.PI * farHz * 2 * t) +
          0.1 * Math.sin(2 * Math.PI * farHz * 3 * t);
        buf[i] = near + far;
      }
      const { hz } = detectPitch(buf, sr);
      expect(Math.abs(frequencyToCentsError(hz, nearHz))).toBeLessThan(0.5);

      // With note-lock hint on C3, tracks C3 even though G#3 is louder!
      const locked = detectPitch(buf, sr, farHz);
      expect(Math.abs(frequencyToCentsError(locked.hz, farHz))).toBeLessThan(0.5);
    }

    // 4. Broadband room noise alone (no musical instrument) produces no false detection
    {
      const noiseOnly = makeRoomNoise(4096, 0.4);
      const { hz } = detectPitch(noiseOnly, sr);
      expect(hz).toBe(0);
    }

    // 5. Plucked string with stiffness inharmonicity (f_h = h * f0 * sqrt(1 + B * h^2))
    //    and fluctuating upper harmonics does not drift sharp with 4th/5th overtones
    {
      const f0 = 110.0; // A2 wound guitar string
      const B = 0.00035; // typical wound string inharmonicity coefficient
      const f1 = f0 * Math.sqrt(1 + B * 1); // true perceived fundamental (~110.019 Hz)

      const makeInharmonicFrame = (upperGain: number) => {
        const buf = new Float32Array(4096);
        for (let i = 0; i < 4096; i++) {
          const t = i / sr;
          let s = 0;
          const amps = [0.55, 0.45, 0.35 * upperGain, 0.4 * upperGain, 0.35 * upperGain];
          for (let h = 1; h <= 5; h++) {
            const fh = h * f0 * Math.sqrt(1 + B * h * h);
            s += amps[h - 1] * Math.sin(2 * Math.PI * fh * t + h * 0.4);
          }
          buf[i] = s;
        }
        return buf;
      };

      const lowUpper = detectPitch(makeInharmonicFrame(0.3), sr);
      const highUpper = detectPitch(makeInharmonicFrame(1.5), sr);

      // Both frames lock closely to perceived fundamental f1 (< 0.8 cents) with < 0.3 cents fluctuation between them
      expect(Math.abs(frequencyToCentsError(lowUpper.hz, f1))).toBeLessThan(0.8);
      expect(Math.abs(frequencyToCentsError(highUpper.hz, f1))).toBeLessThan(0.8);
      expect(Math.abs(frequencyToCentsError(highUpper.hz, lowUpper.hz))).toBeLessThan(0.3);
    }
  });

  it('tracks low bass E1 (41.20 Hz) and B0 (30.87 Hz) accurately even with weak fundamental', () => {
    for (const sr of [44100, 48000]) {
      for (const targetHz of [41.2034, 30.8677]) {
        const buf = new Float32Array(8192);
        for (let i = 0; i < 8192; i++) {
          const t = i / sr;
          // Phone mic rolls off fundamental (0.04) while 2nd-6th harmonics dominate
          buf[i] =
            0.04 * Math.sin(2 * Math.PI * targetHz * t) +
            0.35 * Math.sin(2 * Math.PI * targetHz * 2 * t + 0.3) +
            0.65 * Math.sin(2 * Math.PI * targetHz * 3 * t + 0.7) +
            0.60 * Math.sin(2 * Math.PI * targetHz * 4 * t + 1.1) +
            0.40 * Math.sin(2 * Math.PI * targetHz * 5 * t + 1.5) +
            0.25 * Math.sin(2 * Math.PI * targetHz * 6 * t + 1.9);
        }
        const { hz, clarity } = detectPitch(buf, sr);
        expect(clarity).toBeGreaterThan(0.28);
        expect(Math.abs(frequencyToCentsError(hz, targetHz))).toBeLessThan(0.8);
      }
    }
  });
});
