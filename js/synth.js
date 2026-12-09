import {
  SYNTH_TIMBRES,
  arpeggioMidiNotes,
  midiToFrequency,
  tonicMidiNote,
} from './musicTheory.js';
import { parseSoundFont2 } from './sf2Player.js';

/**
 * Zero-backend Web Audio API polyphonic Grand Piano & choral synthesizer.
 *
 * Acoustic piano modeling features:
 * - Detuned unison string pair + stretched inharmonic overtone shimmer
 * - Pitch-scaled brightness & two-stage prompt/aftersound decay
 * - Velocity-sensitive felt-hammer woody attack transient
 * - Subtle stereo keyboard panning (bass left -> treble right)
 * - Procedural stereo parlor room ambience (ConvolverNode generated on init, zero external files)
 * - Clip-free polyphonic gain staging + gentle transparent master limiter
 * - Per-channel SATB voice separation so unison parts can mute independently
 */
export class CafeWebSynthesizer {
  constructor() {
    this.ctx = null;
    this.dryBus = null;
    this.reverbSendBus = null;
    this.reverbConvolver = null;
    this.reverbReturnGain = null;
    this.masterGain = null;
    this.compressor = null;
    this.hammerNoiseBuffer = null;

    this.timbre = SYNTH_TIMBRES.WARM_PIANO;
    this.pianoSf2 = null;
    this.waveCache = new Map();

    // Keyed by `${channelTag}:${midi}` -> voice object
    this.voices = new Map();
    // Tracks currently active MIDI notes for live piano keyboard illumination
    this.highlightedKeyboardNotes = new Map();
    this.sequenceTimers = new Set();
    this.isPlayingSequence = false;

    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emitState() {
    const activeMidiSet = new Set(this.highlightedKeyboardNotes.values());
    for (const fn of this.listeners) {
      fn({
        activeMidiNotes: activeMidiSet,
        isPlayingSequence: this.isPlayingSequence,
        audioReady: Boolean(this.ctx && this.ctx.state === 'running'),
      });
    }
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      // Transparent master bus limiter (never clips even on huge 8-note chords!)
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.setValueAtTime(-8, this.ctx.currentTime);
      this.compressor.knee.setValueAtTime(14, this.ctx.currentTime);
      this.compressor.ratio.setValueAtTime(8, this.ctx.currentTime);
      this.compressor.attack.setValueAtTime(0.002, this.ctx.currentTime);
      this.compressor.release.setValueAtTime(0.14, this.ctx.currentTime);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(0.86, this.ctx.currentTime);

      // Gentle warm soundboard EQ (slight 220Hz wood warmth, tame harsh >8kHz sheen)
      const warmthEq = this.ctx.createBiquadFilter();
      warmthEq.type = 'lowshelf';
      warmthEq.frequency.setValueAtTime(240, this.ctx.currentTime);
      warmthEq.gain.setValueAtTime(2.2, this.ctx.currentTime);

      this.dryBus = this.ctx.createGain();
      this.dryBus.gain.setValueAtTime(1.0, this.ctx.currentTime);

      // Parallel procedural stereo parlor reverb (0.95s warm wooden decay, zero external assets)
      this.reverbSendBus = this.ctx.createGain();
      this.reverbSendBus.gain.setValueAtTime(1.0, this.ctx.currentTime);

      this.reverbConvolver = this.ctx.createConvolver();
      this.reverbConvolver.buffer = this.createParlorImpulseResponse(this.ctx, 0.95);

      this.reverbReturnGain = this.ctx.createGain();
      this.reverbReturnGain.gain.setValueAtTime(0.45, this.ctx.currentTime);

      this.dryBus.connect(warmthEq);
      this.reverbSendBus.connect(this.reverbConvolver);
      this.reverbConvolver.connect(this.reverbReturnGain);
      this.reverbReturnGain.connect(warmthEq);

      warmthEq.connect(this.masterGain);
      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);

      this.hammerNoiseBuffer = this.createHammerNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().then(() => this.emitState()).catch(() => {});
    }
    return this.ctx;
  }

  createParlorImpulseResponse(ctx, durationSeconds) {
    const sr = ctx.sampleRate;
    const length = Math.floor(sr * durationSeconds);
    const impulse = ctx.createBuffer(2, length, sr);

    // Deterministic warm stereo room impulse with natural early reflections & HF damping
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let seed = ch === 0 ? 1234567 : 7654321;
      let lp = 0;
      for (let i = 0; i < length; i++) {
        seed = (seed * 16807) % 2147483647;
        const white = (seed / 1073741823.5) - 1;
        const t = i / length;
        // Progressive low-pass damping mimics wooden parlor walls
        const alpha = Math.max(0.08, 0.42 * (1 - t * 0.78));
        lp += alpha * (white - lp);
        const env = Math.pow(1 - t, 2.8);
        data[i] = lp * env * 0.55;
      }
    }
    return impulse;
  }

  createHammerNoiseBuffer(ctx) {
    const length = Math.floor(ctx.sampleRate * 0.04); // 40ms short noise buffer
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let seed = 9876543;
    for (let i = 0; i < length; i++) {
      seed = (seed * 16807) % 2147483647;
      const white = (seed / 1073741823.5) - 1;
      const env = Math.exp(-i / (ctx.sampleRate * 0.008));
      data[i] = white * env;
    }
    return buf;
  }

  unlock() {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => this.emitState()).catch(() => {});
    }
    return ctx.state === 'running';
  }

  isAudioUnlocked() {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  setTimbre(timbreId) {
    if (SYNTH_TIMBRES[timbreId]) {
      this.timbre = SYNTH_TIMBRES[timbreId];
    }
  }

  /**
   * Asynchronously fetches and parses the bundled multi-sampled Grand Piano SoundFont (.sf2).
   * Falls back seamlessly to additive synthesis until ready.
   */
  async loadPianoSoundFont(url = 'assets/grand_piano.sf2') {
    try {
      const resp = await fetch(url);
      if (!resp.ok) return false;
      const buf = await resp.arrayBuffer();
      this.pianoSf2 = parseSoundFont2(buf);
      return true;
    } catch (err) {
      console.warn('Grand Piano SF2 unavailable, using fallback additive piano:', err);
      return false;
    }
  }

  getPeriodicWave(ctx, timbre, registerBucket) {
    const cacheKey = `${timbre.id}:${registerBucket}`;
    const cached = this.waveCache.get(cacheKey);
    if (cached) return cached;

    // Pitch-scaled spectrum: richer bass, balanced mid, purer treble
    const brightnessExp = registerBucket === 'bass' ? 0.85 : registerBucket === 'treble' ? 1.45 : 1.05;
    const real = new Float32Array(timbre.harmonics.length);
    const imag = new Float32Array(timbre.harmonics.length);
    for (let i = 1; i < timbre.harmonics.length; i++) {
      imag[i] = i === 1 ? timbre.harmonics[i] : timbre.harmonics[i] * Math.pow(0.88, (i - 1) * (brightnessExp - 1));
    }
    const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
    this.waveCache.set(cacheKey, wave);
    return wave;
  }

  /**
   * Starts a sustained polyphonic voice on a specific channelTag.
   * channelTag: 0 = finger piano, 1..4 = SATB practice parts, 5 = tonic/arpeggio, 6 = tapped score note
   */
  noteOn(midi, velocity = 0.85, channelTag = 0, showOnKeyboard = channelTag === 0 || channelTag === 5) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const voiceKey = `${channelTag}:${midi}`;
    if (this.voices.has(voiceKey)) {
      this.noteOff(midi, channelTag, true);
    }

    const now = ctx.currentTime;
    const t = this.timbre;

    // Use real multi-sampled Yamaha Grand Piano SF2 whenever WARM_PIANO is active & loaded!
    if (t.id === 'WARM_PIANO' && this.pianoSf2) {
      const zone = this.pianoSf2.zoneForMidi(midi);
      if (zone) {
        this.triggerSf2Voice(ctx, voiceKey, midi, velocity, channelTag, zone, showOnKeyboard);
        return;
      }
    }

    const freq = midiToFrequency(midi);
    const semitonesFromC4 = (midi - 60) / 12;
    const pitchDecayScale = Math.max(0.45, Math.min(2.5, Math.pow(2, semitonesFromC4 * 0.40)));
    const registerBucket = midi < 52 ? 'bass' : midi > 74 ? 'treble' : 'mid';
    const wave = this.getPeriodicWave(ctx, t, registerBucket);

    const nodesToStop = [];
    const nodesToDisconnect = [];

    // Dynamic velocity- & pitch-tracked lowpass filter simulates felt-hammer string damping
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const velBright = 0.65 + 0.55 * velocity;
    const startCut = Math.min(12500, Math.max(800, freq * t.filterStartMult * velBright));
    const endCut = Math.min(8500, Math.max(380, freq * t.filterEndMult));
    filter.frequency.setValueAtTime(startCut, now);
    filter.frequency.exponentialRampToValueAtTime(endCut, now + t.filterDecay / pitchDecayScale);
    filter.Q.setValueAtTime(0.65, now);

    // Primary string oscillator
    const osc1 = ctx.createOscillator();
    osc1.setPeriodicWave(wave);
    osc1.frequency.setValueAtTime(freq, now);
    osc1.connect(filter);
    osc1.start(now);
    nodesToStop.push(osc1);
    nodesToDisconnect.push(osc1, filter);

    // Detuned unison string pair (simulating the 2-3 strings per piano hammer!)
    if (t.unisonDetuneCents > 0) {
      const osc2 = ctx.createOscillator();
      osc2.setPeriodicWave(wave);
      osc2.frequency.setValueAtTime(freq, now);
      osc2.detune.setValueAtTime(t.unisonDetuneCents, now);
      const uniGain = ctx.createGain();
      uniGain.gain.setValueAtTime(0.46, now);
      osc2.connect(uniGain);
      uniGain.connect(filter);
      osc2.start(now);
      nodesToStop.push(osc2);
      nodesToDisconnect.push(osc2, uniGain);
    }

    // Stretched inharmonic overtone shimmer (real stiff steel string physics!)
    if (t.inharmonicityB > 0 && freq * 3.1 < ctx.sampleRate * 0.42) {
      const bEff = t.inharmonicityB * Math.max(0.4, Math.min(2.8, Math.pow(2, semitonesFromC4 * 0.45)));
      const stretched3 = freq * 3 * Math.sqrt(1 + 9 * bEff);
      const oscInh = ctx.createOscillator();
      oscInh.type = 'sine';
      oscInh.frequency.setValueAtTime(stretched3, now);
      const inhGain = ctx.createGain();
      inhGain.gain.setValueAtTime(0.0001, now);
      inhGain.gain.linearRampToValueAtTime(0.16 * velocity, now + t.attack);
      inhGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34 / pitchDecayScale);
      oscInh.connect(inhGain);
      inhGain.connect(filter);
      oscInh.start(now);
      nodesToStop.push(oscInh);
      nodesToDisconnect.push(oscInh, inhGain);
    }

    // Main ADSR + pitch-scaled natural acoustic aftersound decay
    const gain = ctx.createGain();
    const peak = Math.max(0.01, velocity * t.masterGain * 0.52);
    const sustainGain = Math.max(0.001, peak * t.sustain);
    const decayDur = t.decay / pitchDecayScale;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + t.attack);
    gain.gain.exponentialRampToValueAtTime(sustainGain, now + t.attack + decayDur);
    if (t.isPercussive) {
      // Natural slow acoustic piano singing decay instead of flat organ hold
      const aftersoundSec = (t.id === 'HOLIDAY_CHIME' ? 1.8 : 4.2) / pitchDecayScale;
      gain.gain.exponentialRampToValueAtTime(0.0004, now + t.attack + decayDur + aftersoundSec);
    }
    filter.connect(gain);
    nodesToDisconnect.push(gain);

    // Subtle felt-hammer woody strike transient
    if (t.hammerNoise > 0 && this.hammerNoiseBuffer) {
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this.hammerNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.max(520, Math.min(3000, freq * 2.5)), now);
      bp.Q.setValueAtTime(1.1, now);
      const hGain = ctx.createGain();
      hGain.gain.setValueAtTime(t.hammerNoise * velocity * velocity * t.masterGain * 0.85, now);
      noiseSrc.connect(bp);
      bp.connect(hGain);
      hGain.connect(this.dryBus);
      noiseSrc.start(now);
      nodesToStop.push(noiseSrc);
      nodesToDisconnect.push(noiseSrc, bp, hGain);
    }

    // Subtle stereo placement across keyboard (bass slightly left, treble slightly right)
    let voiceOutput = gain;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      const pan = Math.max(-0.26, Math.min(0.26, ((midi - 60) / 30) * 0.24));
      panner.pan.setValueAtTime(pan, now);
      gain.connect(panner);
      voiceOutput = panner;
      nodesToDisconnect.push(panner);
    }

    voiceOutput.connect(this.dryBus);

    // Parallel reverb send for warm parlor piano room depth
    if (t.reverbSend > 0) {
      const revSend = ctx.createGain();
      revSend.gain.setValueAtTime(t.reverbSend, now);
      voiceOutput.connect(revSend);
      revSend.connect(this.reverbSendBus);
      nodesToDisconnect.push(revSend);
    }

    this.voices.set(voiceKey, {
      nodesToStop,
      nodesToDisconnect,
      gain,
      midi,
      channelTag,
      release: t.release,
    });

    if (showOnKeyboard) {
      this.highlightedKeyboardNotes.set(voiceKey, midi);
      this.emitState();
    }
  }

  triggerSf2Voice(ctx, voiceKey, midi, velocity, channelTag, zone, showOnKeyboard) {
    const now = ctx.currentTime;
    const buffer = this.pianoSf2.getAudioBuffer(ctx, zone);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const semitoneShift = (midi - zone.rootKey) + (zone.tuningCents / 100);
    src.playbackRate.setValueAtTime(Math.pow(2, semitoneShift / 12), now);
    if (zone.loopEnabled) {
      src.loop = true;
      src.loopStart = (zone.loopStart - zone.sampleStart) / zone.sampleRate;
      src.loopEnd = (zone.loopEnd - zone.sampleStart) / zone.sampleRate;
    }

    // Velocity-sensitive lowpass warmth filter (soft notes warm & mellow, loud notes open & sparkling)
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const cutoffHz = Math.max(2200, Math.min(12500, 2400 + 9800 * Math.pow(velocity, 1.35)));
    filter.frequency.setValueAtTime(cutoffHz, now);
    filter.Q.setValueAtTime(0.6, now);

    // Calibrated headroom gain + 1.5ms click-free attack ramp
    const gain = ctx.createGain();
    const peak = Math.max(0.015, 0.36 * zone.gainLinear * (0.28 + 0.72 * velocity * velocity));
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.0018);

    const nodesToDisconnect = [src, filter, gain];
    src.connect(filter);
    filter.connect(gain);

    // Preserve authentic SF2 keyboard stereo pan (bass left -> treble right)
    let voiceOut = gain;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      const pan = Math.max(-0.35, Math.min(0.35, zone.pan * 0.65));
      panner.pan.setValueAtTime(pan, now);
      gain.connect(panner);
      voiceOut = panner;
      nodesToDisconnect.push(panner);
    }

    voiceOut.connect(this.dryBus);

    // Subtle parlor room ambience send
    const revSend = ctx.createGain();
    revSend.gain.setValueAtTime(0.14, now);
    voiceOut.connect(revSend);
    revSend.connect(this.reverbSendBus);
    nodesToDisconnect.push(revSend);

    src.start(now);

    const voiceObj = {
      nodesToStop: [src],
      nodesToDisconnect,
      gain,
      midi,
      channelTag,
      release: zone.releaseSeconds,
    };
    this.voices.set(voiceKey, voiceObj);

    src.onended = () => {
      if (this.voices.get(voiceKey) === voiceObj) {
        this.voices.delete(voiceKey);
        const hadHl = this.highlightedKeyboardNotes.delete(voiceKey);
        if (hadHl) this.emitState();
      }
      for (const n of nodesToDisconnect) {
        try { n.disconnect(); } catch { /* ignore */ }
      }
    };

    if (showOnKeyboard) {
      this.highlightedKeyboardNotes.set(voiceKey, midi);
      this.emitState();
    }
  }

  noteOff(midi, channelTag = 0, fastCut = false) {
    const voiceKey = `${channelTag}:${midi}`;
    const voice = this.voices.get(voiceKey);
    const hadHighlight = this.highlightedKeyboardNotes.delete(voiceKey);

    if (voice && this.ctx) {
      this.voices.delete(voiceKey);
      const now = this.ctx.currentTime;
      const rel = fastCut ? 0.032 : voice.release;
      try {
        voice.gain.gain.cancelScheduledValues(now);
        const currentVal = Math.max(0.0001, voice.gain.gain.value);
        voice.gain.gain.setValueAtTime(currentVal, now);
        voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + rel);
        for (const src of voice.nodesToStop) {
          try {
            src.stop(now + rel + 0.025);
          } catch {
            // already stopped
          }
        }
        setTimeout(() => {
          for (const node of voice.nodesToDisconnect) {
            try {
              node.disconnect();
            } catch {
              // already disconnected
            }
          }
        }, Math.ceil((rel + 0.08) * 1000));
      } catch {
        // ignore Web Audio state race
      }
    }

    if (hadHighlight) {
      this.emitState();
    }
  }

  releaseChannel(channelTag) {
    const keys = [];
    for (const [k, v] of this.voices.entries()) {
      if (v.channelTag === channelTag) keys.push([k, v.midi]);
    }
    for (const [, midi] of keys) {
      this.noteOff(midi, channelTag);
    }
  }

  scoreNoteOn(midi, velocity, channelTag) {
    this.noteOn(midi, velocity, channelTag, false);
  }

  scoreNoteOff(midi, channelTag) {
    this.noteOff(midi, channelTag);
  }

  cancelSequence() {
    for (const id of this.sequenceTimers) {
      clearTimeout(id);
    }
    this.sequenceTimers.clear();
    this.releaseChannel(5);
    if (this.isPlayingSequence) {
      this.isPlayingSequence = false;
      this.emitState();
    }
  }

  scheduleTimer(fn, ms) {
    const id = setTimeout(() => {
      this.sequenceTimers.delete(id);
      fn();
    }, ms);
    this.sequenceTimers.add(id);
    return id;
  }

  playRootNote(midi, holdMs = 1150) {
    this.cancelSequence();
    this.isPlayingSequence = true;
    this.noteOn(midi, 0.90, 5, true);
    this.emitState();

    this.scheduleTimer(() => {
      this.noteOff(midi, 5);
      this.isPlayingSequence = false;
      this.emitState();
    }, holdMs);
  }

  playTonicArpeggio(key, octave = 4) {
    this.cancelSequence();
    const notes = arpeggioMidiNotes(key, octave);
    this.isPlayingSequence = true;
    this.emitState();

    const stepMs = 195;
    notes.forEach((midi, idx) => {
      this.scheduleTimer(() => {
        const vel = idx === 0 || idx === notes.length - 1 ? 0.88 : 0.78;
        this.noteOn(midi, vel, 5, true);
      }, idx * stepMs);
    });

    const releaseAt = notes.length * stepMs + 820;
    this.scheduleTimer(() => {
      for (const midi of notes) {
        this.noteOff(midi, 5);
      }
      this.isPlayingSequence = false;
      this.emitState();
    }, releaseAt);
  }

  playTonic(key, mode = 'TONIC_ARPEGGIO', octave = 4) {
    if (mode === 'ROOT_NOTE') {
      this.playRootNote(tonicMidiNote(key, octave));
    } else {
      this.playTonicArpeggio(key, octave);
    }
  }

  playTappedNote(midi) {
    this.releaseChannel(6);
    this.noteOn(midi, 0.90, 6, true);
    return setTimeout(() => {
      this.noteOff(midi, 6);
    }, 720);
  }

  stopAll() {
    this.cancelSequence();
    const allKeys = Array.from(this.voices.values()).map((v) => [v.midi, v.channelTag]);
    for (const [midi, tag] of allKeys) {
      this.noteOff(midi, tag, true);
    }
    this.highlightedKeyboardNotes.clear();
    this.emitState();
  }
}
