import {
  isInChordMidi,
  isTonicMidi,
  midiToLabel,
  pitchClassFromSemitone,
} from './musicTheory.js';

const COMPUTER_KEY_OFFSETS = [
  { code: 'KeyA', offset: 0,  label: 'A' },
  { code: 'KeyW', offset: 1,  label: 'W' },
  { code: 'KeyS', offset: 2,  label: 'S' },
  { code: 'KeyE', offset: 3,  label: 'E' },
  { code: 'KeyD', offset: 4,  label: 'D' },
  { code: 'KeyF', offset: 5,  label: 'F' },
  { code: 'KeyT', offset: 6,  label: 'T' },
  { code: 'KeyG', offset: 7,  label: 'G' },
  { code: 'KeyY', offset: 8,  label: 'Y' },
  { code: 'KeyH', offset: 9,  label: 'H' },
  { code: 'KeyU', offset: 10, label: 'U' },
  { code: 'KeyJ', offset: 11, label: 'J' },
  { code: 'KeyK', offset: 12, label: 'K' },
];

const BLACK_SEMITONES = new Set([1, 3, 6, 8, 10]);

/**
 * Multi-touch finger-played and computer-keyboard playable piano component.
 * Supports Pointer Events glissando across keys, live tonic & triad markers,
 * and active-note illumination during tonic arpeggio playback.
 */
export class PianoKeyboardComponent {
  constructor(container, { onNoteOn, onNoteOff }) {
    this.container = container;
    this.onNoteOn = onNoteOn;
    this.onNoteOff = onNoteOff;

    this.baseOctave = 4;
    this.keyCountSemitones = 25; // C4..C6 (2 full octaves) on wide viewports
    this.detectedKey = null;
    this.activeMidiNotes = new Set();

    // Multi-touch pointer tracking: pointerId -> midiNote
    this.pointerNotes = new Map();
    // Computer keyboard tracking: KeyboardEvent.code -> midiNote
    this.computerKeyNotes = new Map();

    this.keyElements = new Map(); // midi -> HTMLElement
    this.boundPointerMove = (e) => this.handlePointerMove(e);
    this.boundPointerUp = (e) => this.handlePointerUp(e);
    this.boundResize = () => this.updateResponsiveRange();

    this.initEvents();
    this.updateResponsiveRange();
  }

  initEvents() {
    this.container.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    window.addEventListener('pointercancel', this.boundPointerUp);
    window.addEventListener('resize', this.boundResize);
  }

  updateResponsiveRange() {
    const desired = window.innerWidth < 560 ? 18 : 25; // 1.5 octaves mobile, 2 octaves tablet/desktop
    if (desired !== this.keyCountSemitones || this.keyElements.size === 0) {
      this.keyCountSemitones = desired;
      this.render();
    }
  }

  setBaseOctave(octave) {
    if (this.baseOctave === octave) return;
    this.releaseAllPointers();
    this.baseOctave = octave;
    this.render();
  }

  setDetectedKey(musicalKey) {
    this.detectedKey = musicalKey;
    this.refreshKeyStates();
  }

  setActiveMidiNotes(midiSet) {
    this.activeMidiNotes = new Set(midiSet);
    this.refreshKeyStates();
  }

  getStartMidi() {
    return (this.baseOctave + 1) * 12; // C of baseOctave (C4 = 60)
  }

  render() {
    this.container.innerHTML = '';
    this.keyElements.clear();

    const startMidi = this.getStartMidi();
    const endMidi = startMidi + this.keyCountSemitones - 1;

    const whiteKeys = [];
    const blackKeys = [];

    for (let midi = startMidi; midi <= endMidi; midi++) {
      const semi = midi % 12;
      if (BLACK_SEMITONES.has(semi)) {
        blackKeys.push({ midi, whiteIdx: whiteKeys.length });
      } else {
        whiteKeys.push({ midi });
      }
    }

    const whiteRow = document.createElement('div');
    whiteRow.className = 'piano-white-row';

    const hintByOffset = new Map(COMPUTER_KEY_OFFSETS.map((k) => [k.offset, k.label]));

    whiteKeys.forEach(({ midi }) => {
      const btn = document.createElement('div');
      btn.className = 'piano-key piano-key--white';
      btn.dataset.midi = String(midi);
      btn.setAttribute('role', 'button');
      btn.setAttribute('aria-label', midiToLabel(midi));

      const pc = pitchClassFromSemitone(midi);
      const octave = Math.floor(midi / 12) - 1;
      const offset = midi - startMidi;
      const kbHint = hintByOffset.get(offset);

      btn.innerHTML = `
        <span class="piano-key__tonic-dot" aria-hidden="true"></span>
        ${kbHint ? `<span class="piano-key__kb-hint">${kbHint}</span>` : ''}
        <span class="piano-key__label">${pc.semitone === 0 ? `C${octave}` : pc.displayName}</span>
      `;
      whiteRow.appendChild(btn);
      this.keyElements.set(midi, btn);
    });

    const blackLayer = document.createElement('div');
    blackLayer.className = 'piano-black-layer';
    const whiteWidthPct = 100 / whiteKeys.length;
    const blackWidthPct = whiteWidthPct * 0.62;

    blackKeys.forEach(({ midi, whiteIdx }) => {
      const btn = document.createElement('div');
      btn.className = 'piano-key piano-key--black';
      btn.dataset.midi = String(midi);
      btn.setAttribute('role', 'button');
      btn.setAttribute('aria-label', midiToLabel(midi));
      btn.style.left = `${whiteIdx * whiteWidthPct - blackWidthPct / 2}%`;
      btn.style.width = `${blackWidthPct}%`;

      const pc = pitchClassFromSemitone(midi);
      const offset = midi - startMidi;
      const kbHint = hintByOffset.get(offset);

      btn.innerHTML = `
        <span class="piano-key__tonic-dot" aria-hidden="true"></span>
        ${kbHint ? `<span class="piano-key__kb-hint">${kbHint}</span>` : ''}
        <span class="piano-key__label">${pc.displayName}</span>
      `;
      blackLayer.appendChild(btn);
      this.keyElements.set(midi, btn);
    });

    this.container.appendChild(whiteRow);
    this.container.appendChild(blackLayer);
    this.refreshKeyStates();
  }

  refreshKeyStates() {
    for (const [midi, el] of this.keyElements.entries()) {
      const isTonic = isTonicMidi(midi, this.detectedKey);
      const isChord = !isTonic && isInChordMidi(midi, this.detectedKey);
      const isPressed = this.activeMidiNotes.has(midi);

      el.classList.toggle('is-tonic', Boolean(isTonic));
      el.classList.toggle('is-chord', Boolean(isChord));
      el.classList.toggle('is-pressed', Boolean(isPressed));
    }
  }

  midiFromPoint(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const keyEl = el ? el.closest('.piano-key') : null;
    if (!keyEl || !this.container.contains(keyEl)) return null;
    return parseInt(keyEl.dataset.midi, 10);
  }

  handlePointerDown(e) {
    const keyEl = e.target.closest('.piano-key');
    if (!keyEl) return;
    e.preventDefault();
    const midi = parseInt(keyEl.dataset.midi, 10);
    if (Number.isNaN(midi)) return;

    try {
      this.container.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }

    this.pointerNotes.set(e.pointerId, midi);
    this.onNoteOn(midi);
  }

  handlePointerMove(e) {
    if (!this.pointerNotes.has(e.pointerId)) return;
    const prevMidi = this.pointerNotes.get(e.pointerId);
    const nextMidi = this.midiFromPoint(e.clientX, e.clientY);
    if (nextMidi === prevMidi) return;

    if (prevMidi !== null && prevMidi !== undefined) {
      this.pointerNotes.delete(e.pointerId);
      if (!this.isMidiHeldByOtherPointer(prevMidi)) {
        this.onNoteOff(prevMidi);
      }
    }
    if (nextMidi !== null) {
      this.pointerNotes.set(e.pointerId, nextMidi);
      this.onNoteOn(nextMidi);
    } else {
      // Keep pointer active so sliding back onto keys resumes smoothly
      this.pointerNotes.set(e.pointerId, null);
    }
  }

  handlePointerUp(e) {
    if (!this.pointerNotes.has(e.pointerId)) return;
    const prevMidi = this.pointerNotes.get(e.pointerId);
    this.pointerNotes.delete(e.pointerId);
    if (prevMidi !== null && prevMidi !== undefined && !this.isMidiHeldByOtherPointer(prevMidi)) {
      this.onNoteOff(prevMidi);
    }
  }

  isMidiHeldByOtherPointer(midi) {
    for (const m of this.pointerNotes.values()) {
      if (m === midi) return true;
    }
    for (const m of this.computerKeyNotes.values()) {
      if (m === midi) return true;
    }
    return false;
  }

  releaseAllPointers() {
    const held = new Set([...this.pointerNotes.values(), ...this.computerKeyNotes.values()]);
    this.pointerNotes.clear();
    this.computerKeyNotes.clear();
    for (const midi of held) {
      if (midi !== null && midi !== undefined) this.onNoteOff(midi);
    }
  }

  handleComputerKeyDown(e) {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return false;
    const mapping = COMPUTER_KEY_OFFSETS.find((k) => k.code === e.code);
    if (!mapping) return false;
    const midi = this.getStartMidi() + mapping.offset;
    if (!this.keyElements.has(midi)) return false;
    if (this.computerKeyNotes.has(e.code)) return true;
    this.computerKeyNotes.set(e.code, midi);
    this.onNoteOn(midi);
    return true;
  }

  handleComputerKeyUp(e) {
    if (!this.computerKeyNotes.has(e.code)) return false;
    const midi = this.computerKeyNotes.get(e.code);
    this.computerKeyNotes.delete(e.code);
    if (!this.isMidiHeldByOtherPointer(midi)) {
      this.onNoteOff(midi);
    }
    return true;
  }
}
