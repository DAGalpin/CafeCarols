import {
  isInChordMidi,
  isTonicMidi,
  midiToLabel,
  pitchClassFromSemitone,
  tonicMidiNote,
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

/** Minimum white-key width matching standard touch keyboard matrix pitch (~GBoard 36 px). */
export const MIN_WHITE_KEY_WIDTH_PX = 36;
export const MAX_WHITE_KEY_WIDTH_PX = 88;
export const DEFAULT_WHITE_KEY_WIDTH_PX = 48;
export const MIN_MIDI = 36; // C2
export const MAX_MIDI = 108; // C8

/** Ordered list of all 43 white-key MIDI notes from C2 (36) through C8 (108). */
export const ALL_WHITE_MIDIS = [];
for (let m = MIN_MIDI; m <= MAX_MIDI; m++) {
  if (!BLACK_SEMITONES.has(m % 12)) ALL_WHITE_MIDIS.push(m);
}
export const TOTAL_WHITE_KEYS = ALL_WHITE_MIDIS.length;

export const PIANO_KEY_SIZE_PRESETS = [
  { id: 'COMPACT', shortLabel: 'Compact', menuTitle: 'Compact', menuSubtitle: 'GBoard size (~36 px)', whiteKeyWidthPx: 36, keyboardHeightPx: 112 },
  { id: 'MEDIUM', shortLabel: 'Medium', menuTitle: 'Medium', menuSubtitle: 'Balanced (~48 px)', whiteKeyWidthPx: 48, keyboardHeightPx: 128 },
  { id: 'LARGE', shortLabel: 'Large', menuTitle: 'Large', menuSubtitle: 'Easy touch (~64 px)', whiteKeyWidthPx: 64, keyboardHeightPx: 150 },
  { id: 'EXTRA_LARGE', shortLabel: 'XL', menuTitle: 'Extra Large', menuSubtitle: 'Big keys (~82 px)', whiteKeyWidthPx: 82, keyboardHeightPx: 172 },
];

export function clampWhiteKeyWidthPx(widthPx) {
  if (!Number.isFinite(widthPx)) return DEFAULT_WHITE_KEY_WIDTH_PX;
  return Math.max(MIN_WHITE_KEY_WIDTH_PX, Math.min(MAX_WHITE_KEY_WIDTH_PX, widthPx));
}

export function computeVisibleWhiteKeyCount(containerWidthPx, targetWhiteKeyWidthPx) {
  const safeContainer = Math.max(180, Number.isFinite(containerWidthPx) ? containerWidthPx : 640);
  const clampedTarget = clampWhiteKeyWidthPx(targetWhiteKeyWidthPx);
  const maxKeysForGboardMin = Math.max(5, Math.min(TOTAL_WHITE_KEYS, Math.floor(safeContainer / MIN_WHITE_KEY_WIDTH_PX)));
  const minKeysForMaxWidth = Math.max(5, Math.min(Math.min(7, maxKeysForGboardMin), Math.floor(safeContainer / MAX_WHITE_KEY_WIDTH_PX)));
  return Math.max(minKeysForMaxWidth, Math.min(maxKeysForGboardMin, Math.round(safeContainer / clampedTarget)));
}

export function computeKeyboardHeightPx(whiteKeyWidthPx) {
  const clamped = clampWhiteKeyWidthPx(whiteKeyWidthPx);
  const t = (clamped - MIN_WHITE_KEY_WIDTH_PX) / (MAX_WHITE_KEY_WIDTH_PX - MIN_WHITE_KEY_WIDTH_PX);
  return Math.round(112 + t * 66);
}

export function clampStartWhiteIndex(startWhiteIndex, visibleWhiteKeyCount) {
  const safeVisible = Math.max(1, Math.min(TOTAL_WHITE_KEYS, visibleWhiteKeyCount));
  const maxStart = Math.max(0, TOTAL_WHITE_KEYS - safeVisible);
  return Math.max(0, Math.min(maxStart, Math.round(startWhiteIndex)));
}

export function whiteIndexAtOrBelowMidi(midiNote) {
  const clamped = Math.max(MIN_MIDI, Math.min(MAX_MIDI, midiNote));
  const naturalMidi = BLACK_SEMITONES.has(clamped % 12) ? clamped - 1 : clamped;
  const idx = ALL_WHITE_MIDIS.indexOf(naturalMidi);
  return idx >= 0 ? idx : 0;
}

export function autoScrollStartWhiteIndex(musicalKey, baseOctave, visibleWhiteKeyCount) {
  const oct = Math.max(2, Math.min(6, baseOctave || 4));
  const tonicMidi = musicalKey ? tonicMidiNote(musicalKey, oct) : (oct + 1) * 12;
  const anchorIdx = whiteIndexAtOrBelowMidi(tonicMidi);
  return clampStartWhiteIndex(anchorIdx, visibleWhiteKeyCount);
}

export function anchorStartWhiteIndexOnResize(oldStartIndex, oldVisibleCount, newVisibleCount) {
  const center = oldStartIndex + (oldVisibleCount - 1) / 2;
  const nextStart = Math.round(center - (newVisibleCount - 1) / 2);
  return clampStartWhiteIndex(nextStart, newVisibleCount);
}

export function computeTwoHandHorizontalSpan(xPositions) {
  if (!xPositions || xPositions.length < 2) return 0;
  const sorted = [...xPositions].sort((a, b) => a - b);
  const split = Math.floor(sorted.length / 2);
  let leftSum = 0;
  for (let i = 0; i < split; i++) leftSum += sorted[i];
  let rightSum = 0;
  for (let i = split; i < sorted.length; i++) rightSum += sorted[i];
  return Math.max(0, rightSum / (sorted.length - split) - leftSum / split);
}

export function consumeRoughScrollSteps(accumulatedDxPx, whiteKeyWidthPx) {
  const stepPx = Math.max(24, whiteKeyWidthPx);
  if (Math.abs(accumulatedDxPx) < stepPx) {
    return { delta: 0, remainder: accumulatedDxPx };
  }
  const rawSteps = Math.trunc(accumulatedDxPx / stepPx);
  return {
    delta: -rawSteps, // drag left -> positive delta (higher pitch)
    remainder: accumulatedDxPx - rawSteps * stepPx,
  };
}

export function computeResizedWhiteKeyWidthPx(initialKeyWidthPx, initialHandSpanPx, currentHandSpanPx) {
  if (initialHandSpanPx <= 1 || currentHandSpanPx <= 0) {
    return clampWhiteKeyWidthPx(initialKeyWidthPx);
  }
  const ratio = Math.max(0.35, Math.min(2.8, currentHandSpanPx / initialHandSpanPx));
  return clampWhiteKeyWidthPx(initialKeyWidthPx * ratio);
}

export function matchingPresetOrNull(whiteKeyWidthPx) {
  let best = null;
  let bestErr = Infinity;
  for (const preset of PIANO_KEY_SIZE_PRESETS) {
    const err = Math.abs(preset.whiteKeyWidthPx - whiteKeyWidthPx);
    if (err < bestErr) {
      bestErr = err;
      best = preset;
    }
  }
  return bestErr <= 1.5 ? best : null;
}

export function sizeButtonLabel(whiteKeyWidthPx) {
  const preset = matchingPresetOrNull(whiteKeyWidthPx);
  return preset ? preset.shortLabel : `${Math.round(clampWhiteKeyWidthPx(whiteKeyWidthPx))} px`;
}

export function visibleRangeLabel(startWhiteIndex, visibleWhiteKeyCount) {
  const clampedStart = clampStartWhiteIndex(startWhiteIndex, visibleWhiteKeyCount);
  const endIdx = Math.min(ALL_WHITE_MIDIS.length - 1, clampedStart + visibleWhiteKeyCount - 1);
  return `${midiToLabel(ALL_WHITE_MIDIS[clampedStart])}–${midiToLabel(ALL_WHITE_MIDIS[endIdx])}`;
}

/**
 * Multi-touch finger-played and computer-keyboard playable piano component.
 *
 * Supports:
 * - Multi-finger polyphonic chords & glissando (1–2 fingers or stationary 3–4 finger chords)
 * - 3-finger horizontal drag (and desktop wheel scroll) for rough whole-key scrolling across C2..C8
 * - Two-handed 4-finger horizontal pinch-to-zoom down to GBoard touch-key matrix (~36 px)
 * - Automatic rough scrolling to reflect the current carol's detected key signature
 * - Zero fractional keys (exact integer visible white keys, unclipped black keys)
 */
export class PianoKeyboardComponent {
  constructor(container, { onNoteOn, onNoteOff, onLayoutChange = null }) {
    this.container = container;
    this.onNoteOn = onNoteOn;
    this.onNoteOff = onNoteOff;
    this.onLayoutChange = onLayoutChange;

    this.baseOctave = 4;
    this.whiteKeyWidthPx = DEFAULT_WHITE_KEY_WIDTH_PX;
    this.visibleWhiteKeyCount = 15;
    this.startWhiteIndex = autoScrollStartWhiteIndex(null, 4, 15);
    this.detectedKey = null;
    this.activeMidiNotes = new Set();

    // Active touch/mouse pointer coordinates: pointerId -> { x, y }
    this.activePointers = new Map();
    // Active note per playing pointer: pointerId -> midiNote
    this.pointerNotes = new Map();
    // Computer keyboard tracking: KeyboardEvent.code -> midiNote
    this.computerKeyNotes = new Map();

    // Multi-touch gesture state machine: 'PLAY' | 'SCROLL_3F' | 'ZOOM_4F' | 'COOLDOWN'
    this.gestureMode = 'PLAY';
    this.threeFingerTracking = false;
    this.threeFingerBaselineX = 0;
    this.lastThreeFingerCentroidX = 0;
    this.scrollAccumulatedPx = 0;
    this.fourFingerTracking = false;
    this.zoomInitialSpanPx = 0;
    this.zoomInitialKeyWidthPx = DEFAULT_WHITE_KEY_WIDTH_PX;
    this.wheelAccumulatedPx = 0;

    this.keyElements = new Map(); // midi -> HTMLElement
    this.hudEl = null;

    this.boundPointerMove = (e) => this.handlePointerMove(e);
    this.boundPointerUp = (e) => this.handlePointerUp(e);
    this.boundResize = () => this.updateResponsiveRange({ preserveCenter: false });

    this.initEvents();
    this.updateResponsiveRange({ preserveCenter: false });
  }

  initEvents() {
    this.container.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    this.container.addEventListener('wheel', (e) => this.handleWheel(e), { passive: false });
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);
    window.addEventListener('pointercancel', this.boundPointerUp);
    window.addEventListener('resize', this.boundResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateResponsiveRange({ preserveCenter: false }));
      this.resizeObserver.observe(this.container);
    }
  }

  getContainerWidthPx() {
    const rect = this.container.getBoundingClientRect();
    if (rect.width >= 160) return rect.width;
    return Math.min(window.innerWidth - 40, 820);
  }

  updateResponsiveRange({ preserveCenter = false } = {}) {
    const containerW = this.getContainerWidthPx();
    const nextVisible = computeVisibleWhiteKeyCount(containerW, this.whiteKeyWidthPx);
    const oldVisible = this.visibleWhiteKeyCount;
    const nextStart = preserveCenter
      ? anchorStartWhiteIndexOnResize(this.startWhiteIndex, oldVisible, nextVisible)
      : clampStartWhiteIndex(this.startWhiteIndex, nextVisible);

    const changed = nextVisible !== oldVisible || nextStart !== this.startWhiteIndex || this.keyElements.size === 0;
    this.visibleWhiteKeyCount = nextVisible;
    this.startWhiteIndex = nextStart;
    if (changed) {
      this.render();
      this.emitLayoutChange(false);
    }
  }

  setBaseOctave(octave, { autoScroll = false } = {}) {
    const clamped = Math.max(2, Math.min(5, octave));
    const changed = this.baseOctave !== clamped;
    this.baseOctave = clamped;
    if (changed || autoScroll) {
      this.releaseAllPointers();
      this.startWhiteIndex = autoScrollStartWhiteIndex(this.detectedKey, this.baseOctave, this.visibleWhiteKeyCount);
      this.render();
      this.emitLayoutChange(false);
    }
  }

  setDetectedKey(musicalKey, { autoScroll = false } = {}) {
    this.detectedKey = musicalKey;
    if (autoScroll && musicalKey) {
      const nextStart = autoScrollStartWhiteIndex(musicalKey, this.baseOctave, this.visibleWhiteKeyCount);
      if (nextStart !== this.startWhiteIndex) {
        this.releaseAllPointers();
        this.startWhiteIndex = nextStart;
        this.render();
        this.emitLayoutChange(false);
        return;
      }
    }
    this.refreshKeyStates();
  }

  setWhiteKeyWidthPx(widthPx, { preserveCenter = false, persist = false } = {}) {
    const clamped = clampWhiteKeyWidthPx(widthPx);
    const oldVisible = this.visibleWhiteKeyCount;
    const containerW = this.getContainerWidthPx();
    const nextVisible = computeVisibleWhiteKeyCount(containerW, clamped);
    const nextStart = preserveCenter
      ? anchorStartWhiteIndexOnResize(this.startWhiteIndex, oldVisible, nextVisible)
      : clampStartWhiteIndex(this.startWhiteIndex, nextVisible);

    this.whiteKeyWidthPx = clamped;
    this.visibleWhiteKeyCount = nextVisible;
    this.startWhiteIndex = nextStart;
    this.render();
    this.emitLayoutChange(persist);
  }

  scrollByWhiteKeys(deltaWhiteKeys) {
    if (!deltaWhiteKeys) return;
    const nextStart = clampStartWhiteIndex(this.startWhiteIndex + deltaWhiteKeys, this.visibleWhiteKeyCount);
    if (nextStart === this.startWhiteIndex) return;
    this.startWhiteIndex = nextStart;
    this.render();
    this.emitLayoutChange(false);
  }

  setActiveMidiNotes(midiSet) {
    this.activeMidiNotes = new Set(midiSet);
    this.refreshKeyStates();
  }

  getStartMidi() {
    const clampedStart = clampStartWhiteIndex(this.startWhiteIndex, this.visibleWhiteKeyCount);
    return ALL_WHITE_MIDIS[clampedStart];
  }

  emitLayoutChange(persist) {
    if (!this.onLayoutChange) return;
    this.onLayoutChange({
      startWhiteIndex: this.startWhiteIndex,
      visibleWhiteKeyCount: this.visibleWhiteKeyCount,
      whiteKeyWidthPx: this.whiteKeyWidthPx,
      rangeLabel: visibleRangeLabel(this.startWhiteIndex, this.visibleWhiteKeyCount),
      sizeLabel: sizeButtonLabel(this.whiteKeyWidthPx),
      persist: Boolean(persist),
    });
  }

  render() {
    this.container.innerHTML = '';
    this.keyElements.clear();

    const heightPx = computeKeyboardHeightPx(this.whiteKeyWidthPx);
    this.container.style.height = `${heightPx}px`;
    const isGesturing = this.gestureMode === 'SCROLL_3F' || this.gestureMode === 'ZOOM_4F';
    this.container.classList.toggle('is-gesturing', isGesturing);

    const clampedStart = clampStartWhiteIndex(this.startWhiteIndex, this.visibleWhiteKeyCount);
    const startMidi = ALL_WHITE_MIDIS[clampedStart];

    // Top 3px scroll-window position bar across C2..C8
    const scrollTrack = document.createElement('div');
    scrollTrack.className = 'piano-scroll-track';
    const scrollThumb = document.createElement('div');
    scrollThumb.className = 'piano-scroll-thumb';
    const leftPct = (clampedStart / TOTAL_WHITE_KEYS) * 100;
    const widthPct = (this.visibleWhiteKeyCount / TOTAL_WHITE_KEYS) * 100;
    scrollThumb.style.left = `${leftPct}%`;
    scrollThumb.style.width = `${widthPct}%`;
    scrollTrack.appendChild(scrollThumb);
    this.container.appendChild(scrollTrack);

    const whiteKeys = [];
    const blackKeys = [];
    let midi = startMidi;
    while (whiteKeys.length < this.visibleWhiteKeyCount && midi <= MAX_MIDI) {
      if (!BLACK_SEMITONES.has(midi % 12)) {
        whiteKeys.push({ midi, whiteIdx: whiteKeys.length });
      } else if (whiteKeys.length > 0 && whiteKeys.length < this.visibleWhiteKeyCount) {
        blackKeys.push({ midi, whiteIdx: whiteKeys.length });
      }
      midi++;
    }

    const whiteRow = document.createElement('div');
    whiteRow.className = 'piano-white-row';

    const hintByOffset = new Map(COMPUTER_KEY_OFFSETS.map((k) => [k.offset, k.label]));
    const compactLabels = this.whiteKeyWidthPx < 42;

    whiteKeys.forEach(({ midi: keyMidi, whiteIdx }) => {
      const btn = document.createElement('div');
      btn.className = compactLabels ? 'piano-key piano-key--white is-compact' : 'piano-key piano-key--white';
      btn.dataset.midi = String(keyMidi);
      btn.setAttribute('role', 'button');
      btn.setAttribute('aria-label', midiToLabel(keyMidi));

      const pc = pitchClassFromSemitone(keyMidi);
      const octave = Math.floor(keyMidi / 12) - 1;
      const offset = keyMidi - startMidi;
      const kbHint = hintByOffset.get(offset);
      const labelText = (pc.semitone === 0 || whiteIdx === 0) ? `${pc.displayName}${octave}` : pc.displayName;

      btn.innerHTML = `
        <span class="piano-key__tonic-dot" aria-hidden="true"></span>
        ${kbHint ? `<span class="piano-key__kb-hint">${kbHint}</span>` : ''}
        <span class="piano-key__label">${labelText}</span>
      `;
      whiteRow.appendChild(btn);
      this.keyElements.set(keyMidi, btn);
    });

    const blackLayer = document.createElement('div');
    blackLayer.className = 'piano-black-layer';
    const whiteWidthPct = 100 / Math.max(1, whiteKeys.length);
    const blackWidthPct = whiteWidthPct * 0.62;

    blackKeys.forEach(({ midi: keyMidi, whiteIdx }) => {
      const btn = document.createElement('div');
      btn.className = compactLabels ? 'piano-key piano-key--black is-compact' : 'piano-key piano-key--black';
      btn.dataset.midi = String(keyMidi);
      btn.setAttribute('role', 'button');
      btn.setAttribute('aria-label', midiToLabel(keyMidi));
      btn.style.left = `${whiteIdx * whiteWidthPct - blackWidthPct / 2}%`;
      btn.style.width = `${blackWidthPct}%`;

      const pc = pitchClassFromSemitone(keyMidi);
      const offset = keyMidi - startMidi;
      const kbHint = hintByOffset.get(offset);

      btn.innerHTML = `
        <span class="piano-key__tonic-dot" aria-hidden="true"></span>
        ${kbHint ? `<span class="piano-key__kb-hint">${kbHint}</span>` : ''}
        <span class="piano-key__label">${pc.displayName}</span>
      `;
      blackLayer.appendChild(btn);
      this.keyElements.set(keyMidi, btn);
    });

    this.container.appendChild(whiteRow);
    this.container.appendChild(blackLayer);

    // Transient HUD pill shown while actively 3-finger scrolling or 4-finger pinch resizing
    const hud = document.createElement('div');
    hud.className = isGesturing ? 'piano-gesture-hud' : 'piano-gesture-hud is-hidden';
    if (this.gestureMode === 'SCROLL_3F') {
      hud.textContent = `⇄ ${visibleRangeLabel(clampedStart, this.visibleWhiteKeyCount)}`;
    } else if (this.gestureMode === 'ZOOM_4F') {
      hud.textContent = `↔ ${this.visibleWhiteKeyCount} keys • ${sizeButtonLabel(this.whiteKeyWidthPx)}`;
    }
    this.container.appendChild(hud);
    this.hudEl = hud;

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

  updateGestureHud() {
    const isGesturing = this.gestureMode === 'SCROLL_3F' || this.gestureMode === 'ZOOM_4F';
    this.container.classList.toggle('is-gesturing', isGesturing);
    if (!this.hudEl) return;
    this.hudEl.classList.toggle('is-hidden', !isGesturing);
    if (this.gestureMode === 'SCROLL_3F') {
      this.hudEl.textContent = `⇄ ${visibleRangeLabel(this.startWhiteIndex, this.visibleWhiteKeyCount)}`;
    } else if (this.gestureMode === 'ZOOM_4F') {
      this.hudEl.textContent = `↔ ${this.visibleWhiteKeyCount} keys • ${sizeButtonLabel(this.whiteKeyWidthPx)}`;
    }
  }

  midiFromPoint(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const keyEl = el ? el.closest('.piano-key') : null;
    if (!keyEl || !this.container.contains(keyEl)) return null;
    return parseInt(keyEl.dataset.midi, 10);
  }

  handleWheel(e) {
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!delta) return;
    e.preventDefault();
    this.wheelAccumulatedPx += -delta;
    const stepPx = Math.max(36, this.getContainerWidthPx() / Math.max(1, this.visibleWhiteKeyCount));
    const { delta: keySteps, remainder } = consumeRoughScrollSteps(this.wheelAccumulatedPx, stepPx);
    this.wheelAccumulatedPx = remainder;
    if (keySteps !== 0) {
      this.scrollByWhiteKeys(keySteps);
    }
  }

  handlePointerDown(e) {
    if (!this.container.contains(e.target)) return;
    e.preventDefault();

    try {
      this.container.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }

    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const count = this.activePointers.size;

    if (this.gestureMode === 'COOLDOWN') return;

    // Upgrade active 3-finger scroll into 4-finger pinch if 4th finger lands
    if (this.gestureMode === 'SCROLL_3F' && count >= 4) {
      const xs = [...this.activePointers.values()].map((p) => p.x);
      this.zoomInitialSpanPx = Math.max(48, computeTwoHandHorizontalSpan(xs));
      this.zoomInitialKeyWidthPx = this.whiteKeyWidthPx;
      this.fourFingerTracking = true;
      this.threeFingerTracking = false;
      this.gestureMode = 'ZOOM_4F';
      this.updateGestureHud();
      return;
    }

    if (this.gestureMode !== 'PLAY') return;

    if (count >= 4) {
      const xs = [...this.activePointers.values()].map((p) => p.x);
      this.fourFingerTracking = true;
      this.threeFingerTracking = false;
      this.zoomInitialSpanPx = Math.max(48, computeTwoHandHorizontalSpan(xs));
      this.zoomInitialKeyWidthPx = this.whiteKeyWidthPx;
    } else if (count === 3) {
      const xs = [...this.activePointers.values()].map((p) => p.x);
      const centroidX = xs.reduce((a, b) => a + b, 0) / xs.length;
      this.threeFingerTracking = true;
      this.threeFingerBaselineX = centroidX;
      this.lastThreeFingerCentroidX = centroidX;
      this.scrollAccumulatedPx = 0;
    }

    const midi = this.midiFromPoint(e.clientX, e.clientY);
    if (midi !== null && !Number.isNaN(midi)) {
      const already = this.isMidiHeldByOtherPointer(midi);
      this.pointerNotes.set(e.pointerId, midi);
      if (!already) this.onNoteOn(midi);
    }
  }

  handlePointerMove(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const count = this.activePointers.size;
    if (this.gestureMode === 'COOLDOWN') return;

    const xs = [...this.activePointers.values()].map((p) => p.x);
    const whiteWidthPx = Math.max(24, this.getContainerWidthPx() / Math.max(1, this.visibleWhiteKeyCount));

    if (this.gestureMode === 'ZOOM_4F') {
      if (count < 4) {
        this.emitLayoutChange(true);
        this.gestureMode = 'COOLDOWN';
        this.fourFingerTracking = false;
        this.updateGestureHud();
        return;
      }
      const spanPx = computeTwoHandHorizontalSpan(xs);
      const nextWidth = computeResizedWhiteKeyWidthPx(this.zoomInitialKeyWidthPx, this.zoomInitialSpanPx, spanPx);
      if (Math.abs(nextWidth - this.whiteKeyWidthPx) >= 0.4) {
        this.setWhiteKeyWidthPx(nextWidth, { preserveCenter: true, persist: false });
      }
      return;
    }

    if (this.gestureMode === 'SCROLL_3F') {
      if (count < 3) {
        this.gestureMode = 'COOLDOWN';
        this.threeFingerTracking = false;
        this.updateGestureHud();
        return;
      }
      const centroidX = xs.reduce((a, b) => a + b, 0) / xs.length;
      this.scrollAccumulatedPx += (centroidX - this.lastThreeFingerCentroidX);
      this.lastThreeFingerCentroidX = centroidX;
      const { delta, remainder } = consumeRoughScrollSteps(this.scrollAccumulatedPx, whiteWidthPx);
      this.scrollAccumulatedPx = remainder;
      if (delta !== 0) {
        this.scrollByWhiteKeys(delta);
      }
      return;
    }

    // Check 4-finger pinch latch from PLAY mode
    if (count >= 4 && this.fourFingerTracking) {
      const spanPx = computeTwoHandHorizontalSpan(xs);
      const spanDelta = Math.abs(spanPx - this.zoomInitialSpanPx);
      const ratioDelta = Math.abs(spanPx / this.zoomInitialSpanPx - 1);
      if (spanDelta >= 14 || ratioDelta >= 0.06) {
        this.releasePointerNotesOnly();
        this.gestureMode = 'ZOOM_4F';
        const nextWidth = computeResizedWhiteKeyWidthPx(this.zoomInitialKeyWidthPx, this.zoomInitialSpanPx, spanPx);
        this.setWhiteKeyWidthPx(nextWidth, { preserveCenter: true, persist: false });
        return;
      }
    }

    // Check 3-finger rough scroll latch from PLAY mode
    if (count === 3 && this.threeFingerTracking) {
      const centroidX = xs.reduce((a, b) => a + b, 0) / xs.length;
      const totalDx = centroidX - this.threeFingerBaselineX;
      if (Math.abs(totalDx) >= 16) {
        this.releasePointerNotesOnly();
        this.gestureMode = 'SCROLL_3F';
        this.scrollAccumulatedPx = totalDx;
        this.lastThreeFingerCentroidX = centroidX;
        const { delta, remainder } = consumeRoughScrollSteps(this.scrollAccumulatedPx, whiteWidthPx);
        this.scrollAccumulatedPx = remainder;
        if (delta !== 0) {
          this.scrollByWhiteKeys(delta);
        } else {
          this.updateGestureHud();
        }
        return;
      }
      this.lastThreeFingerCentroidX = centroidX;
    }

    // Standard single/multi-finger glissando in PLAY mode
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
      const already = this.isMidiHeldByOtherPointer(nextMidi);
      this.pointerNotes.set(e.pointerId, nextMidi);
      if (!already) this.onNoteOn(nextMidi);
    } else {
      this.pointerNotes.set(e.pointerId, null);
    }
  }

  handlePointerUp(e) {
    const wasTracked = this.activePointers.delete(e.pointerId);
    const prevMidi = this.pointerNotes.get(e.pointerId);
    if (this.pointerNotes.has(e.pointerId)) {
      this.pointerNotes.delete(e.pointerId);
      if (prevMidi !== null && prevMidi !== undefined && !this.isMidiHeldByOtherPointer(prevMidi)) {
        this.onNoteOff(prevMidi);
      }
    }

    if (!wasTracked) return;
    const count = this.activePointers.size;
    if (count === 0) {
      if (this.gestureMode === 'ZOOM_4F') {
        this.emitLayoutChange(true);
      }
      this.gestureMode = 'PLAY';
      this.threeFingerTracking = false;
      this.fourFingerTracking = false;
      this.scrollAccumulatedPx = 0;
      this.updateGestureHud();
      return;
    }

    if (this.gestureMode === 'ZOOM_4F' && count < 4) {
      this.emitLayoutChange(true);
      this.gestureMode = 'COOLDOWN';
      this.fourFingerTracking = false;
      this.updateGestureHud();
    } else if (this.gestureMode === 'SCROLL_3F' && count < 3) {
      this.gestureMode = 'COOLDOWN';
      this.threeFingerTracking = false;
      this.updateGestureHud();
    } else if (this.gestureMode === 'PLAY') {
      if (count < 4) this.fourFingerTracking = false;
      if (count !== 3) this.threeFingerTracking = false;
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

  releasePointerNotesOnly() {
    const held = new Set(this.pointerNotes.values());
    this.pointerNotes.clear();
    for (const midi of held) {
      if (midi !== null && midi !== undefined && !this.isMidiHeldByOtherPointer(midi)) {
        this.onNoteOff(midi);
      }
    }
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
