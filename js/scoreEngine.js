import { VOICE_PARTS, VOICE_PART_ORDER } from './musicTheory.js';

export const MIN_TEMPO_MULTIPLIER = 0.50;
export const MAX_TEMPO_MULTIPLIER = 1.60;
export const MIN_BPM = 40;
export const MAX_BPM = 220;

/**
 * Policy: Tonic chord / root auto-play on carol switch is automatically disabled whenever the
 * Practice Mode playback panel is open (whether actively playing or paused) or while actively
 * thumb-scrubbing through carols.
 */
export function shouldAutoPlayTonicOnCarolChange({
  autoPlayOnCarolChange,
  isPracticePanelOpen,
  isPracticePlaying,
  isThumbScrubbing = false,
}) {
  return Boolean(autoPlayOnCarolChange) &&
    !isPracticePanelOpen &&
    !isPracticePlaying &&
    !isThumbScrubbing;
}

/**
 * Parsed multi-part SATB choral score with unfolded repeat & multiple-ending playback timeline
 * and zero-gap tied-note tracking.
 */
export class CarolScore {
  constructor(dto) {
    this.carolId = dto.carolId;
    this.defaultBpm = Math.max(40, Math.min(220, dto.defaultBpm || 108));
    this.notes = (dto.notes || [])
      .map((n) => ({
        id: n.id,
        pageIndex: n.p,
        partCode: n.v,
        part: VOICE_PARTS[n.v] || VOICE_PARTS.S,
        midiNote: n.m,
        startBeat: n.b,
        durationBeats: Math.max(0.125, n.d),
        endBeat: n.b + Math.max(0.125, n.d),
        nx: n.x,
        ny: n.y,
        radius: Math.max(0.006, Math.min(0.028, n.r || 0.008)),
        tiedFromPrev: Boolean(n.t),
        tuplet: Math.max(1, Math.min(7, n.tu || 1)),
        isTriplet: (n.tu || 1) === 3,
      }))
      .sort((a, b) => a.startBeat - b.startBeat || VOICE_PART_ORDER.indexOf(a.partCode) - VOICE_PART_ORDER.indexOf(b.partCode));

    const maxNoteEnd = this.notes.reduce((acc, n) => Math.max(acc, n.endBeat), 0);
    this.totalBeats = Math.max(dto.totalBeats || 0, maxNoteEnd);

    const parsedParts = (dto.availableParts || []).filter((p) => VOICE_PARTS[p]);
    this.availableParts = parsedParts.length
      ? parsedParts
      : VOICE_PART_ORDER.filter((code) => this.notes.some((n) => n.partCode === code));

    const rawSegs = (dto.segments || [])
      .map((seg) => ({
        writtenStartBeat: seg.s,
        writtenEndBeat: seg.e,
        label: seg.l || '',
        lengthBeats: Math.max(0, seg.e - seg.s),
      }))
      .filter((seg) => seg.lengthBeats > 0.05);

    this.effectiveSegments = rawSegs.length
      ? rawSegs
      : [{ writtenStartBeat: 0, writtenEndBeat: this.totalBeats, label: '', lengthBeats: this.totalBeats }];

    this.unfoldedTotalBeats = this.effectiveSegments.reduce((sum, s) => sum + s.lengthBeats, 0);
    this.hasRepeats = this.effectiveSegments.length > 1;
    this.hasTriplets = this.notes.some((n) => n.isTriplet);

    // Group notes by 0-based PDF page for fast tap hit-testing and overlay rendering
    this.notesByPage = new Map();
    for (const note of this.notes) {
      if (!this.notesByPage.has(note.pageIndex)) {
        this.notesByPage.set(note.pageIndex, []);
      }
      this.notesByPage.get(note.pageIndex).push(note);
    }

    // Precompute continuous audio tie chains (A -> B -> C merged into one sustained span),
    // plus lookup maps for zero-gap visual handoff and note-to-chain resolution.
    this.tieChains = [];
    this.tieChainByNoteId = new Map();
    this.tiedSourceNoteIds = new Set();
    for (const code of VOICE_PART_ORDER) {
      const voiceNotes = this.notes
        .filter((n) => n.partCode === code)
        .sort((a, b) => a.startBeat - b.startBeat || a.id - b.id);
      for (let i = 0; i < voiceNotes.length; i++) {
        const curr = voiceNotes[i];
        let linkedPrev = null;
        if (curr.tiedFromPrev) {
          for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
            const prev = voiceNotes[j];
            if (
              prev.midiNote === curr.midiNote &&
              curr.startBeat >= prev.startBeat - 0.01 &&
              curr.startBeat - prev.endBeat <= 0.35
            ) {
              linkedPrev = prev;
              break;
            }
          }
        }
        const prevChain = linkedPrev ? this.tieChainByNoteId.get(linkedPrev.id) : null;
        if (linkedPrev && prevChain) {
          prevChain.endBeat = Math.max(prevChain.endBeat, curr.endBeat);
          prevChain.noteIds.push(curr.id);
          prevChain.isTripletTail = curr.isTriplet;
          this.tieChainByNoteId.set(curr.id, prevChain);
          this.tiedSourceNoteIds.add(linkedPrev.id);
        } else {
          const chain = {
            rootNoteId: curr.id,
            partCode: curr.partCode,
            part: curr.part,
            midiNote: curr.midiNote,
            startBeat: curr.startBeat,
            endBeat: curr.endBeat,
            noteIds: [curr.id],
            isTripletTail: curr.isTriplet,
          };
          this.tieChains.push(chain);
          this.tieChainByNoteId.set(curr.id, chain);
        }
      }
    }
  }

  contiguousRunBounds(segmentIndex) {
    const segs = this.effectiveSegments;
    if (!segs.length) return [0, this.totalBeats];
    const idx = Math.max(0, Math.min(segs.length - 1, segmentIndex));
    let startIdx = idx;
    while (startIdx > 0 && !this.isNonContiguousTransition(startIdx - 1, startIdx)) {
      startIdx--;
    }
    let endIdx = idx;
    while (endIdx < segs.length - 1 && !this.isNonContiguousTransition(endIdx, endIdx + 1)) {
      endIdx++;
    }
    return [segs[startIdx].writtenStartBeat, segs[endIdx].writtenEndBeat];
  }

  resolvePlaybackPosition(unfoldedBeat) {
    const clamped = Math.max(0, Math.min(this.unfoldedTotalBeats, unfoldedBeat));
    let acc = 0;
    for (let idx = 0; idx < this.effectiveSegments.length; idx++) {
      const seg = this.effectiveSegments[idx];
      const segEnd = acc + seg.lengthBeats;
      if (clamped < segEnd || idx === this.effectiveSegments.length - 1) {
        const localOffset = Math.max(0, Math.min(seg.lengthBeats, clamped - acc));
        return {
          segmentIndex: idx,
          writtenBeat: seg.writtenStartBeat + localOffset,
          segment: seg,
        };
      }
      acc = segEnd;
    }
    const last = this.effectiveSegments[this.effectiveSegments.length - 1];
    return {
      segmentIndex: this.effectiveSegments.length - 1,
      writtenBeat: last.writtenEndBeat,
      segment: last,
    };
  }

  unfoldedBeatForWrittenBeat(writtenBeat) {
    let acc = 0;
    for (const seg of this.effectiveSegments) {
      if (writtenBeat >= seg.writtenStartBeat - 0.05 && writtenBeat < seg.writtenEndBeat + 0.05) {
        const offset = Math.max(0, Math.min(seg.lengthBeats, writtenBeat - seg.writtenStartBeat));
        return Math.max(0, Math.min(this.unfoldedTotalBeats, acc + offset));
      }
      acc += seg.lengthBeats;
    }
    return Math.max(0, Math.min(this.unfoldedTotalBeats, writtenBeat));
  }

  isNonContiguousTransition(fromIdx, toIdx) {
    if (fromIdx === toIdx) return false;
    const from = this.effectiveSegments[fromIdx];
    const to = this.effectiveSegments[toIdx];
    if (!from || !to) return true;
    return Math.abs(to.writtenStartBeat - from.writtenEndBeat) > 0.15;
  }

  pageForWrittenBeat(writtenBeat) {
    const active = this.notes.find((n) => writtenBeat >= n.startBeat && writtenBeat < n.endBeat);
    if (active) return active.pageIndex;
    const upcoming = this.notes.find((n) => n.startBeat >= writtenBeat);
    if (upcoming) return upcoming.pageIndex;
    return this.notes.length ? this.notes[this.notes.length - 1].pageIndex : null;
  }

  pageForUnfoldedBeat(unfoldedBeat) {
    return this.pageForWrittenBeat(this.resolvePlaybackPosition(unfoldedBeat).writtenBeat);
  }

  findNearestNote(
    pageIndex,
    nx,
    ny,
    pageAspectHeightOverWidth = 792 / 612,
    maxRadiusNormalizedWidth = 0.044,
    preferredParts = new Set(VOICE_PART_ORDER)
  ) {
    const candidates = this.notesByPage.get(pageIndex);
    if (!candidates || !candidates.length) return null;

    let bestNote = null;
    let bestScore = Infinity;
    for (const note of candidates) {
      const dx = note.nx - nx;
      const dy = (note.ny - ny) * pageAspectHeightOverWidth;
      const dist = Math.hypot(dx, dy);
      if (dist <= maxRadiusNormalizedWidth) {
        const penalty = preferredParts.has(note.partCode) ? 0 : 0.004;
        const weighted = dist + penalty;
        if (weighted < bestScore) {
          bestScore = weighted;
          bestNote = note;
        }
      }
    }
    return bestNote;
  }
}

/**
 * Real-time SATB Practice Mode playback engine supporting:
 * - Unfolded repeats & multiple endings (1st Ending / Repeat / 2nd Ending)
 * - Smooth tied-note sustain across beats/barlines
 * - Independent live toggling of Soprano, Alto, Tenor, and Bass parts
 * - Smooth real-time tempo control
 * - Automatic forward & backward page turns
 */
export class ScorePlaybackEngine {
  constructor(synthesizer) {
    this.synth = synthesizer;
    this.currentScore = null;
    this.rafId = null;
    this.lastTimestamp = 0;
    this.activeNoteMap = new Map();     // visual: note.id -> note
    this.activeAudioChains = new Map(); // audio: chain.rootNoteId -> chain
    this.lastSegmentIndex = -1;
    this.listeners = new Set();

    this.state = this.createEmptyState();
  }

  createEmptyState() {
    return {
      carolId: null,
      isPlaying: false,
      currentBeat: 0,
      totalBeats: 0,
      defaultBpm: 108,
      tempoMultiplier: 1.0,
      availableParts: [],
      enabledParts: new Set(VOICE_PART_ORDER),
      soundingNotes: [],
      activePageIndex: null,
      currentSectionLabel: '',
      hasRepeats: false,
      hasTriplets: false,
      isPlayingTriplet: false,
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getEffectiveBpm() {
    return Math.max(
      MIN_BPM,
      Math.min(MAX_BPM, Math.round(this.state.defaultBpm * this.state.tempoMultiplier))
    );
  }

  getSnapshot() {
    const effectiveBpm = this.getEffectiveBpm();
    const progress = this.state.totalBeats > 0
      ? Math.max(0, Math.min(1, this.state.currentBeat / this.state.totalBeats))
      : 0;
    const allPartsEnabled =
      this.state.availableParts.length > 0 &&
      this.state.availableParts.every((p) => this.state.enabledParts.has(p));
    const elapsedSeconds = effectiveBpm > 0 ? Math.round((this.state.currentBeat / effectiveBpm) * 60) : 0;
    const totalSeconds = effectiveBpm > 0 ? Math.round((this.state.totalBeats / effectiveBpm) * 60) : 0;

    return {
      ...this.state,
      enabledParts: new Set(this.state.enabledParts),
      soundingNotes: Array.from(this.state.soundingNotes),
      effectiveBpm,
      progress,
      allPartsEnabled,
      elapsedSeconds,
      totalSeconds,
    };
  }

  emit() {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
  }

  loadScore(score) {
    if (this.currentScore && score && this.currentScore.carolId === score.carolId) return;
    this.stopAndReleaseActiveVoices();
    this.currentScore = score;
    this.lastSegmentIndex = -1;

    if (!score) {
      this.state = {
        ...this.createEmptyState(),
        tempoMultiplier: this.state.tempoMultiplier,
      };
      this.emit();
      return;
    }

    const parts = score.availableParts.length ? [...score.availableParts] : [...VOICE_PART_ORDER];
    const startPos = score.resolvePlaybackPosition(0);
    this.state = {
      carolId: score.carolId,
      isPlaying: false,
      currentBeat: 0,
      totalBeats: score.unfoldedTotalBeats,
      defaultBpm: score.defaultBpm,
      tempoMultiplier: Math.max(MIN_TEMPO_MULTIPLIER, Math.min(MAX_TEMPO_MULTIPLIER, this.state.tempoMultiplier)),
      availableParts: parts,
      enabledParts: new Set(parts),
      soundingNotes: [],
      activePageIndex: score.pageForWrittenBeat(startPos.writtenBeat),
      currentSectionLabel: startPos.segment.label,
      hasRepeats: score.hasRepeats,
      hasTriplets: score.hasTriplets,
      isPlayingTriplet: false,
    };
    this.emit();
  }

  togglePlayPause() {
    if (this.state.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  play() {
    const score = this.currentScore;
    if (!score || !score.notes.length) return;
    this.synth.unlock();

    if (this.state.currentBeat >= score.unfoldedTotalBeats - 0.05) {
      this.state.currentBeat = 0;
      this.lastSegmentIndex = -1;
    }

    if (!score.availableParts.some((p) => this.state.enabledParts.has(p))) {
      this.state.enabledParts = new Set(score.availableParts);
    }

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.state.isPlaying = true;
    this.lastTimestamp = performance.now();
    const pos = this.syncNotesForUnfoldedBeat(score, this.state.currentBeat, this.state.enabledParts);
    this.state.soundingNotes = Array.from(this.activeNoteMap.values());
    this.state.currentSectionLabel = pos.segment.label;
    this.state.isPlayingTriplet = this.state.soundingNotes.some((n) => n.isTriplet);
    this.emit();

    const tick = (now) => {
      if (!this.state.isPlaying || this.currentScore !== score) return;
      const dtSeconds = Math.max(0, Math.min(0.1, (now - this.lastTimestamp) / 1000));
      this.lastTimestamp = now;

      const beatsPerSecond = this.getEffectiveBpm() / 60;
      const nextBeat = this.state.currentBeat + dtSeconds * beatsPerSecond;

      if (nextBeat >= score.unfoldedTotalBeats) {
        this.releaseAllScoreVoices();
        this.lastSegmentIndex = -1;
        const startPos = score.resolvePlaybackPosition(0);
        this.state.isPlaying = false;
        this.state.currentBeat = 0;
        this.state.soundingNotes = [];
        this.state.activePageIndex = score.pageForWrittenBeat(startPos.writtenBeat);
        this.state.currentSectionLabel = startPos.segment.label;
        this.state.isPlayingTriplet = false;
        this.rafId = null;
        this.emit();
        return;
      }

      const nextPos = this.syncNotesForUnfoldedBeat(score, nextBeat, this.state.enabledParts);
      const sounding = Array.from(this.activeNoteMap.values());
      const activePage = sounding.length ? sounding[0].pageIndex : score.pageForWrittenBeat(nextPos.writtenBeat);

      this.state.currentBeat = nextBeat;
      this.state.soundingNotes = sounding;
      this.state.activePageIndex = activePage;
      this.state.currentSectionLabel = nextPos.segment.label;
      this.state.isPlayingTriplet = sounding.some((n) => n.isTriplet);
      this.emit();

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  pause() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.releaseAllScoreVoices();
    this.state.isPlaying = false;
    this.state.soundingNotes = [];
    this.state.isPlayingTriplet = false;
    this.emit();
  }

  restart() {
    const wasPlaying = this.state.isPlaying;
    this.pause();
    this.lastSegmentIndex = -1;
    const score = this.currentScore;
    const startPos = score ? score.resolvePlaybackPosition(0) : null;
    this.state.currentBeat = 0;
    this.state.soundingNotes = [];
    this.state.activePageIndex = startPos ? score.pageForWrittenBeat(startPos.writtenBeat) : null;
    this.state.currentSectionLabel = startPos ? startPos.segment.label : '';
    this.emit();
    if (wasPlaying) this.play();
  }

  seekToProgress(progress) {
    if (!this.currentScore) return;
    const clamped = Math.max(0, Math.min(1, progress));
    this.seekToUnfoldedBeat(clamped * this.currentScore.unfoldedTotalBeats);
  }

  seekToWrittenBeat(writtenBeat) {
    if (!this.currentScore) return;
    this.seekToUnfoldedBeat(this.currentScore.unfoldedBeatForWrittenBeat(writtenBeat));
  }

  seekToUnfoldedBeat(targetBeat) {
    const score = this.currentScore;
    if (!score) return;
    const clamped = Math.max(0, Math.min(score.unfoldedTotalBeats, targetBeat));
    this.releaseAllScoreVoices();
    this.lastSegmentIndex = -1;
    const pos = score.resolvePlaybackPosition(clamped);
    this.state.currentBeat = clamped;
    this.state.soundingNotes = [];
    this.state.activePageIndex = score.pageForWrittenBeat(pos.writtenBeat);
    this.state.currentSectionLabel = pos.segment.label;

    if (this.state.isPlaying) {
      this.syncNotesForUnfoldedBeat(score, clamped, this.state.enabledParts);
      this.state.soundingNotes = Array.from(this.activeNoteMap.values());
    }
    this.emit();
  }

  togglePart(partCode) {
    if (!VOICE_PARTS[partCode]) return;
    if (this.state.enabledParts.has(partCode)) {
      this.state.enabledParts.delete(partCode);
      this.synth.releaseChannel(VOICE_PARTS[partCode].channelTag);
      for (const [id, note] of this.activeNoteMap.entries()) {
        if (note.partCode === partCode) this.activeNoteMap.delete(id);
      }
      for (const [rootId, chain] of this.activeAudioChains.entries()) {
        if (chain.partCode === partCode) this.activeAudioChains.delete(rootId);
      }
      this.state.soundingNotes = Array.from(this.activeNoteMap.values());
    } else {
      this.state.enabledParts.add(partCode);
      if (this.state.isPlaying && this.currentScore) {
        this.syncNotesForUnfoldedBeat(this.currentScore, this.state.currentBeat, this.state.enabledParts);
        this.state.soundingNotes = Array.from(this.activeNoteMap.values());
      }
    }
    this.emit();
  }

  enableAllParts() {
    const avail = this.currentScore?.availableParts?.length ? this.currentScore.availableParts : VOICE_PART_ORDER;
    this.state.enabledParts = new Set(avail);
    if (this.state.isPlaying && this.currentScore) {
      this.syncNotesForUnfoldedBeat(this.currentScore, this.state.currentBeat, this.state.enabledParts);
      this.state.soundingNotes = Array.from(this.activeNoteMap.values());
    }
    this.emit();
  }

  setTempoMultiplier(mult) {
    this.state.tempoMultiplier = Math.max(MIN_TEMPO_MULTIPLIER, Math.min(MAX_TEMPO_MULTIPLIER, mult));
    this.emit();
  }

  adjustBpm(deltaBpm) {
    const target = Math.max(MIN_BPM, Math.min(MAX_BPM, this.getEffectiveBpm() + deltaBpm));
    const newMult = target / Math.max(40, this.state.defaultBpm);
    this.setTempoMultiplier(newMult);
  }

  resetTempo() {
    this.setTempoMultiplier(1.0);
  }

  syncNotesForUnfoldedBeat(score, unfoldedBeat, enabledParts) {
    const pos = score.resolvePlaybackPosition(unfoldedBeat);
    if (this.lastSegmentIndex !== -1 && score.isNonContiguousTransition(this.lastSegmentIndex, pos.segmentIndex)) {
      this.releaseAllScoreVoices();
    }
    this.lastSegmentIndex = pos.segmentIndex;

    const writtenBeat = pos.writtenBeat;
    const segStart = pos.segment.writtenStartBeat;
    const segEnd = pos.segment.writtenEndBeat;

    // 1. Visual highlight tracking (per individual notehead so highlight glides across tied noteheads)
    this.activeNoteMap.clear();
    for (const note of score.notes) {
      if (!enabledParts.has(note.partCode)) continue;
      if (note.startBeat < segStart - 0.05 || note.startBeat >= segEnd - 0.01) continue;
      const effectiveEnd = Math.min(note.endBeat, segEnd);
      const gap = score.tiedSourceNoteIds.has(note.id)
        ? 0
        : (note.isTriplet ? Math.min(0.022, note.durationBeats * 0.04) : Math.min(0.05, note.durationBeats * 0.05));
      const cutoff = Math.max(note.startBeat + 0.03, effectiveEnd - gap);
      if (writtenBeat >= note.startBeat && writtenBeat < cutoff) {
        this.activeNoteMap.set(note.id, note);
      }
    }

    // 2. Audio sustain tracking keyed by precomputed TieChain.rootNoteId:
    //    A tied chain (A -> B -> C) attacks ONCE on A and sustains continuously through C!
    const [runStart, runEnd] = score.contiguousRunBounds(pos.segmentIndex);
    const desiredChains = [];
    const desiredChainIds = new Set();
    for (const chain of score.tieChains) {
      if (!enabledParts.has(chain.partCode)) continue;
      if (chain.endBeat <= runStart + 0.01 || chain.startBeat >= runEnd - 0.01) continue;
      const effectiveStart = Math.max(chain.startBeat, runStart);
      const effectiveEnd = Math.min(chain.endBeat, runEnd);
      const chainDur = Math.max(0.05, effectiveEnd - effectiveStart);
      const gap = chain.isTripletTail
        ? Math.min(0.022, chainDur * 0.04)
        : Math.min(0.05, chainDur * 0.05);
      const cutoff = Math.max(effectiveStart + 0.03, effectiveEnd - gap);
      if (writtenBeat >= effectiveStart && writtenBeat < cutoff) {
        desiredChains.push(chain);
        desiredChainIds.add(chain.rootNoteId);
      }
    }

    // Release ended audio chains
    for (const [rootId, ended] of Array.from(this.activeAudioChains.entries())) {
      if (desiredChainIds.has(rootId)) continue;
      this.activeAudioChains.delete(rootId);
      let stillHeld = false;
      for (const other of this.activeAudioChains.values()) {
        if (other.partCode === ended.partCode && other.midiNote === ended.midiNote) {
          stillHeld = true;
          break;
        }
      }
      if (!stillHeld) {
        this.synth.scoreNoteOff(ended.midiNote, ended.part.channelTag);
      }
    }

    // Attack newly entered audio chains (tied continuations share rootNoteId -> never re-attack!)
    const soloBoost = enabledParts.size === 1 ? 1.08 : 1.0;
    for (const chain of desiredChains) {
      if (this.activeAudioChains.has(chain.rootNoteId)) continue;
      this.activeAudioChains.set(chain.rootNoteId, chain);
      const vel = Math.min(0.96, chain.part.baseVelocity * soloBoost);
      this.synth.scoreNoteOn(chain.midiNote, vel, chain.part.channelTag);
    }

    return pos;
  }

  releaseAllScoreVoices() {
    for (const code of VOICE_PART_ORDER) {
      this.synth.releaseChannel(VOICE_PARTS[code].channelTag);
    }
    this.activeNoteMap.clear();
    this.activeAudioChains.clear();
  }

  stopAndReleaseActiveVoices() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.releaseAllScoreVoices();
    this.lastSegmentIndex = -1;
    this.state.isPlaying = false;
    this.state.soundingNotes = [];
    this.state.isPlayingTriplet = false;
    this.emit();
  }
}
