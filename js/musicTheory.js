/**
 * Core music theory, pitch classes, scales, chords, SATB voice definitions,
 * synthesizer timbre profiles, and client-side key detection for external PDFs.
 */

export const PITCH_CLASSES = [
  { id: 'C',       semitone: 0,  displayName: 'C',  asciiName: 'C',  isBlackKey: false, preferFlats: false },
  { id: 'C_SHARP', semitone: 1,  displayName: 'C♯', asciiName: 'C#', isBlackKey: true,  preferFlats: false },
  { id: 'D',       semitone: 2,  displayName: 'D',  asciiName: 'D',  isBlackKey: false, preferFlats: false },
  { id: 'E_FLAT',  semitone: 3,  displayName: 'E♭', asciiName: 'Eb', isBlackKey: true,  preferFlats: true  },
  { id: 'E',       semitone: 4,  displayName: 'E',  asciiName: 'E',  isBlackKey: false, preferFlats: false },
  { id: 'F',       semitone: 5,  displayName: 'F',  asciiName: 'F',  isBlackKey: false, preferFlats: true  },
  { id: 'F_SHARP', semitone: 6,  displayName: 'F♯', asciiName: 'F#', isBlackKey: true,  preferFlats: false },
  { id: 'G',       semitone: 7,  displayName: 'G',  asciiName: 'G',  isBlackKey: false, preferFlats: false },
  { id: 'A_FLAT',  semitone: 8,  displayName: 'A♭', asciiName: 'Ab', isBlackKey: true,  preferFlats: true  },
  { id: 'A',       semitone: 9,  displayName: 'A',  asciiName: 'A',  isBlackKey: false, preferFlats: false },
  { id: 'B_FLAT',  semitone: 10, displayName: 'B♭', asciiName: 'Bb', isBlackKey: true,  preferFlats: true  },
  { id: 'B',       semitone: 11, displayName: 'B',  asciiName: 'B',  isBlackKey: false, preferFlats: false },
];

export const MUSICAL_MODES = {
  MAJOR: {
    id: 'MAJOR',
    displayName: 'Major',
    shortSuffix: '',
    triadIntervals: [0, 4, 7],
    arpeggioIntervals: [0, 4, 7, 12],
    scaleIntervals: new Set([0, 2, 4, 5, 7, 9, 11]),
  },
  MINOR: {
    id: 'MINOR',
    displayName: 'Minor',
    shortSuffix: 'm',
    triadIntervals: [0, 3, 7],
    arpeggioIntervals: [0, 3, 7, 12],
    scaleIntervals: new Set([0, 2, 3, 5, 7, 8, 10]),
  },
};

export const VOICE_PARTS = {
  S: {
    code: 'S',
    id: 'SOPRANO',
    displayName: 'Soprano',
    shortName: 'S',
    channelTag: 1,
    baseVelocity: 0.86,
    color: '#E04836',
    glowColor: 'rgba(224, 72, 54, 0.38)',
  },
  A: {
    code: 'A',
    id: 'ALTO',
    displayName: 'Alto',
    shortName: 'A',
    channelTag: 2,
    baseVelocity: 0.78,
    color: '#EBA824',
    glowColor: 'rgba(235, 168, 36, 0.38)',
  },
  T: {
    code: 'T',
    id: 'TENOR',
    displayName: 'Tenor',
    shortName: 'T',
    channelTag: 3,
    baseVelocity: 0.78,
    color: '#3DA65C',
    glowColor: 'rgba(61, 166, 92, 0.38)',
  },
  B: {
    code: 'B',
    id: 'BASS',
    displayName: 'Bass',
    shortName: 'B',
    channelTag: 4,
    baseVelocity: 0.84,
    color: '#4A94E0',
    glowColor: 'rgba(74, 148, 224, 0.38)',
  },
};

export const VOICE_PART_ORDER = ['S', 'A', 'T', 'B'];

export const SYNTH_TIMBRES = {
  WARM_PIANO: {
    id: 'WARM_PIANO',
    displayName: 'Grand Piano',
    shortName: 'Piano',
    harmonics: [0, 1.0, 0.56, 0.34, 0.22, 0.14, 0.095, 0.062, 0.040, 0.024, 0.014],
    attack: 0.0045,
    decay: 0.42,
    sustain: 0.36,
    release: 0.28,
    filterStartMult: 7.5,
    filterEndMult: 1.9,
    filterDecay: 0.55,
    unisonDetuneCents: 1.35,
    inharmonicityB: 0.00028,
    hammerNoise: 0.11,
    reverbSend: 0.22,
    isPercussive: true,
    masterGain: 0.30,
  },
  PITCH_PIPE: {
    id: 'PITCH_PIPE',
    displayName: 'Pitch Pipe',
    shortName: 'Pitch Pipe',
    harmonics: [0, 1.0, 0.32, 0.20, 0.09, 0.05, 0.025, 0.012],
    attack: 0.028,
    decay: 0.16,
    sustain: 0.86,
    release: 0.16,
    filterStartMult: 4.5,
    filterEndMult: 3.4,
    filterDecay: 0.30,
    unisonDetuneCents: 0.5,
    inharmonicityB: 0,
    hammerNoise: 0.015,
    reverbSend: 0.12,
    isPercussive: false,
    masterGain: 0.25,
  },
  CHOIR_ORGAN: {
    id: 'CHOIR_ORGAN',
    displayName: 'Choir Organ',
    shortName: 'Organ',
    harmonics: [0, 1.0, 0.54, 0.26, 0.22, 0.08, 0.10, 0.04, 0.05],
    attack: 0.024,
    decay: 0.10,
    sustain: 0.90,
    release: 0.22,
    filterStartMult: 5.0,
    filterEndMult: 4.2,
    filterDecay: 0.25,
    unisonDetuneCents: 1.8,
    inharmonicityB: 0,
    hammerNoise: 0,
    reverbSend: 0.28,
    isPercussive: false,
    masterGain: 0.22,
  },
  HOLIDAY_CHIME: {
    id: 'HOLIDAY_CHIME',
    displayName: 'Holiday Chime',
    shortName: 'Chime',
    harmonics: [0, 1.0, 0.34, 0.22, 0.13, 0.075, 0.045, 0.026, 0.014],
    attack: 0.003,
    decay: 0.65,
    sustain: 0.10,
    release: 0.45,
    filterStartMult: 9.0,
    filterEndMult: 2.8,
    filterDecay: 0.70,
    unisonDetuneCents: 0.9,
    inharmonicityB: 0.00065,
    hammerNoise: 0.05,
    reverbSend: 0.30,
    isPercussive: true,
    masterGain: 0.28,
  },
};

export const TIMBRE_LIST = [
  SYNTH_TIMBRES.WARM_PIANO,
  SYNTH_TIMBRES.PITCH_PIPE,
  SYNTH_TIMBRES.CHOIR_ORGAN,
  SYNTH_TIMBRES.HOLIDAY_CHIME,
];

export function pitchClassFromSemitone(semitone) {
  const idx = ((semitone % 12) + 12) % 12;
  return PITCH_CLASSES[idx];
}

export function parsePitchClass(raw) {
  if (!raw) return null;
  const cleaned = String(raw)
    .trim()
    .replace(/♯|\uE262/g, '#')
    .replace(/♭|\uE260/g, 'b')
    .replace(/sharp/gi, '#')
    .replace(/flat/gi, 'b')
    .replace(/\s+/g, '')
    .toLowerCase();

  switch (cleaned) {
    case 'c': case 'b#': return PITCH_CLASSES[0];
    case 'c#': case 'db': case 'c_sharp': return PITCH_CLASSES[1];
    case 'd': return PITCH_CLASSES[2];
    case 'd#': case 'eb': case 'e_flat': return PITCH_CLASSES[3];
    case 'e': case 'fb': return PITCH_CLASSES[4];
    case 'f': case 'e#': return PITCH_CLASSES[5];
    case 'f#': case 'gb': case 'f_sharp': return PITCH_CLASSES[6];
    case 'g': return PITCH_CLASSES[7];
    case 'g#': case 'ab': case 'a_flat': return PITCH_CLASSES[8];
    case 'a': return PITCH_CLASSES[9];
    case 'a#': case 'bb': case 'b_flat': return PITCH_CLASSES[10];
    case 'b': case 'cb': return PITCH_CLASSES[11];
    default: return null;
  }
}

export function parseMode(raw) {
  if (!raw) return MUSICAL_MODES.MAJOR;
  const norm = String(raw).trim().toLowerCase();
  return norm.startsWith('min') || norm === 'm' ? MUSICAL_MODES.MINOR : MUSICAL_MODES.MAJOR;
}

export function createMusicalKey(tonicOrRaw, modeOrRaw = 'MAJOR') {
  const tonic = typeof tonicOrRaw === 'string' ? (parsePitchClass(tonicOrRaw) || PITCH_CLASSES[0]) : tonicOrRaw;
  const mode = typeof modeOrRaw === 'string' ? parseMode(modeOrRaw) : (modeOrRaw || MUSICAL_MODES.MAJOR);
  return {
    tonic,
    mode,
    displayName: `${tonic.displayName} ${mode.displayName}`,
    shortName: `${tonic.displayName}${mode.shortSuffix}`,
    asciiName: `${tonic.asciiName} ${mode.displayName}`,
  };
}

export function toMidiNote(pitchClass, octave = 4) {
  return Math.max(21, Math.min(108, (octave + 1) * 12 + pitchClass.semitone));
}

export function tonicMidiNote(key, octave = 4) {
  return toMidiNote(key.tonic, octave);
}

export function arpeggioMidiNotes(key, octave = 4) {
  const root = tonicMidiNote(key, octave);
  return key.mode.arpeggioIntervals.map((iv) => Math.max(21, Math.min(108, root + iv)));
}

export function isTonicMidi(midiNote, key) {
  return key && ((midiNote % 12) + 12) % 12 === key.tonic.semitone;
}

export function isInChordMidi(midiNote, key) {
  if (!key) return false;
  const rel = ((midiNote - key.tonic.semitone) % 12 + 12) % 12;
  return key.mode.triadIntervals.includes(rel);
}

export function midiToFrequency(midiNote) {
  return 440 * Math.pow(2, (midiNote - 69) / 12);
}

export function midiToLabel(midiNote) {
  const pc = pitchClassFromSemitone(midiNote);
  const octave = Math.floor(midiNote / 12) - 1;
  return `${pc.displayName}${octave}`;
}

/**
 * Client-side key detection heuristic for user-opened external PDFs.
 * Looks for explicit "Key: X Major/Minor (pickup)" headers in PDF text or FreeText annotations.
 */
export function detectKeyFromPageText(rawText) {
  if (!rawText) return null;
  const text = String(rawText);

  // 1. Explicit "Key: F Major (C)" or "Key of Eb Major" header
  const headerRe = /Key(?:\s*of)?\s*[:\-]\s*([A-G](?:[#♯b♭]|\s*(?:sharp|flat))?)\s*(Major|Minor|Maj|Min|m)?(?:\s*\(([^)]+)\))?/i;
  const m = text.match(headerRe);
  if (m) {
    const tonic = parsePitchClass(m[1]);
    if (tonic) {
      const mode = m[2] ? parseMode(m[2]) : MUSICAL_MODES.MAJOR;
      const startingPitches = [];
      if (m[3]) {
        const tokenRe = /(?<![A-Za-z])([A-G][#♯b♭]?)(?![A-Za-z#♯b♭])/g;
        let tm;
        while ((tm = tokenRe.exec(m[3])) !== null) {
          const pc = parsePitchClass(tm[1]);
          if (pc && !startingPitches.some((p) => p.semitone === pc.semitone)) {
            startingPitches.push(pc);
          }
        }
      }
      return {
        key: createMusicalKey(tonic, mode),
        sourceLabel: 'Detected from PDF',
        startingPitches,
        isManual: false,
      };
    }
  }

  // 2. SMuFL key signature flats/sharps count (U+E260 flat, U+E262 sharp) near clefs
  const flats = (text.match(/\uE260/g) || []).length;
  const sharps = (text.match(/\uE262/g) || []).length;
  if (flats > 0 && flats <= 7 && sharps === 0) {
    const flatMajor = [0, 5, 10, 3, 8, 1, 6, 11];
    return {
      key: createMusicalKey(PITCH_CLASSES[flatMajor[flats]], MUSICAL_MODES.MAJOR),
      sourceLabel: 'Key Signature',
      startingPitches: [],
      isManual: false,
    };
  }
  if (sharps > 0 && sharps <= 7 && flats === 0) {
    const sharpMajor = [0, 7, 2, 9, 4, 11, 6, 1];
    return {
      key: createMusicalKey(PITCH_CLASSES[sharpMajor[sharps]], MUSICAL_MODES.MAJOR),
      sourceLabel: 'Key Signature',
      startingPitches: [],
      isManual: false,
    };
  }

  return null;
}
