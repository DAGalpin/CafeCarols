/**
 * Zero-dependency SoundFont 2.x (.sf2 / RIFF sfbk) parser for browser Web Audio playback.
 *
 * Parses standard INFO, sdta/smpl (16-bit signed LE PCM), and pdta (phdr/pbag/pgen/inst/ibag/igen/shdr)
 * chunks for Bank 0 / Program 0 and builds an O(1) MIDI note -> sample zone lookup table.
 */

const GEN_PAN = 17;
const GEN_RELEASE_VOL_ENV = 38;
const GEN_INSTRUMENT = 41;
const GEN_KEY_RANGE = 43;
const GEN_INITIAL_ATTENUATION = 48;
const GEN_COARSE_TUNE = 51;
const GEN_FINE_TUNE = 52;
const GEN_SAMPLE_ID = 53;
const GEN_SAMPLE_MODES = 54;
const GEN_OVERRIDING_ROOT_KEY = 58;

function readFourCC(bytes, offset) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function readAsciiZ(bytes, offset, maxLen) {
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLen);
  while (end < limit && bytes[end] !== 0) end++;
  let out = '';
  for (let i = offset; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out.trim();
}

export class SoundFont2Bank {
  constructor(name, pcmInt16, zones) {
    this.name = name;
    this.pcmInt16 = pcmInt16;
    this.zones = zones;
    this.audioBufferCache = new WeakMap(); // AudioContext -> Map<zoneIdx, AudioBuffer>

    // O(1) lookup table for MIDI 0..127
    this.zoneByMidi = new Array(128);
    for (let midi = 0; midi < 128; midi++) {
      let match = zones.find((z) => midi >= z.keyLo && midi <= z.keyHi);
      if (!match && zones.length) {
        match = zones.reduce((best, z) =>
          Math.abs(midi - z.rootKey) < Math.abs(midi - best.rootKey) ? z : best
        );
      }
      this.zoneByMidi[midi] = match || null;
    }
  }

  zoneForMidi(midiNote) {
    const idx = Math.max(0, Math.min(127, Math.round(midiNote)));
    return this.zoneByMidi[idx];
  }

  /**
   * Returns (and caches) a Web Audio AudioBuffer for a specific SF2 zone.
   */
  getAudioBuffer(ctx, zone) {
    let byZone = this.audioBufferCache.get(ctx);
    if (!byZone) {
      byZone = new Map();
      this.audioBufferCache.set(ctx, byZone);
    }
    const cached = byZone.get(zone.index);
    if (cached) return cached;

    const length = zone.sampleEnd - zone.sampleStart;
    const buffer = ctx.createBuffer(1, length, zone.sampleRate);
    const channel = buffer.getChannelData(0);
    const inv = 1 / 32768;
    const start = zone.sampleStart;
    const pcm = this.pcmInt16;
    for (let i = 0; i < length; i++) {
      channel[i] = pcm[start + i] * inv;
    }
    byZone.set(zone.index, buffer);
    return buffer;
  }
}

export function parseSoundFont2(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  if (bytes.byteLength < 12) throw new Error('SF2 buffer too small');
  if (readFourCC(bytes, 0) !== 'RIFF' || readFourCC(bytes, 8) !== 'sfbk') {
    throw new Error('Invalid RIFF/sfbk SoundFont2 header');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lists = new Map();

  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const cid = readFourCC(bytes, pos);
    const sz = view.getUint32(pos + 4, true);
    if (pos + 8 + sz > bytes.byteLength) break;
    if (cid === 'LIST' && sz >= 4) {
      const listType = readFourCC(bytes, pos + 8);
      let subMap = lists.get(listType);
      if (!subMap) {
        subMap = new Map();
        lists.set(listType, subMap);
      }
      let sp = pos + 12;
      const listEnd = pos + 8 + sz;
      while (sp + 8 <= listEnd) {
        const scid = readFourCC(bytes, sp);
        const ssz = view.getUint32(sp + 4, true);
        if (sp + 8 + ssz > listEnd) break;
        subMap.set(scid, { offset: sp + 8, size: ssz });
        sp += 8 + ssz + (ssz & 1);
      }
    }
    pos += 8 + sz + (sz & 1);
  }

  const infoMap = lists.get('INFO');
  const inam = infoMap?.get('INAM');
  const sfName = inam ? readAsciiZ(bytes, inam.offset, inam.size) : 'Grand Piano SF2';

  const smpl = lists.get('sdta')?.get('smpl');
  if (!smpl) throw new Error('SF2 missing sdta/smpl chunk');
  const sampleCount = Math.floor(smpl.size / 2);
  // Copy into aligned Int16Array so unaligned RIFF offsets work cleanly everywhere
  const pcmInt16 = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    pcmInt16[i] = view.getInt16(smpl.offset + i * 2, true);
  }

  const pdta = lists.get('pdta');
  if (!pdta) throw new Error('SF2 missing pdta chunk');
  const phdr = pdta.get('phdr');
  const pbag = pdta.get('pbag');
  const pgen = pdta.get('pgen');
  const inst = pdta.get('inst');
  const ibag = pdta.get('ibag');
  const igen = pdta.get('igen');
  const shdr = pdta.get('shdr');
  if (!phdr || !pbag || !pgen || !inst || !ibag || !igen || !shdr) {
    throw new Error('SF2 missing required pdta subchunks');
  }

  const presetCount = Math.max(0, Math.floor(phdr.size / 38) - 1);
  let chosenPreset = -1;
  for (let i = 0; i < presetCount; i++) {
    const base = phdr.offset + i * 38;
    const prog = view.getUint16(base + 20, true);
    const bank = view.getUint16(base + 22, true);
    if (bank === 0 && prog === 0) {
      chosenPreset = i;
      break;
    }
    if (chosenPreset < 0) chosenPreset = i;
  }
  if (chosenPreset < 0) throw new Error('SF2 contains no presets');

  const pBagStart = view.getUint16(phdr.offset + chosenPreset * 38 + 24, true);
  const pBagEnd = view.getUint16(phdr.offset + (chosenPreset + 1) * 38 + 24, true);
  const maxPbag = Math.floor(pbag.size / 4);
  const maxPgen = Math.floor(pgen.size / 4);

  let chosenInst = 0;
  for (let b = pBagStart; b < Math.min(pBagEnd, maxPbag - 1); b++) {
    const gStart = view.getUint16(pbag.offset + b * 4, true);
    const gEnd = view.getUint16(pbag.offset + (b + 1) * 4, true);
    for (let g = gStart; g < Math.min(gEnd, maxPgen); g++) {
      const op = view.getUint16(pgen.offset + g * 4, true);
      if (op === GEN_INSTRUMENT) {
        chosenInst = view.getUint16(pgen.offset + g * 4 + 2, true);
        break;
      }
    }
  }

  const iBagStart = view.getUint16(inst.offset + chosenInst * 22 + 20, true);
  const iBagEnd = view.getUint16(inst.offset + (chosenInst + 1) * 22 + 20, true);
  const maxIbag = Math.floor(ibag.size / 4);
  const maxIgen = Math.floor(igen.size / 4);
  const maxShdr = Math.floor(shdr.size / 46);

  let globalAttenCb = 0;
  let globalReleaseTc = null;
  let globalCoarse = 0;
  let globalFine = 0;
  let globalSampleMode = 0;
  let globalPan = 0;

  const zones = [];
  for (let z = iBagStart; z < Math.min(iBagEnd, maxIbag - 1); z++) {
    const gStart = view.getUint16(ibag.offset + z * 4, true);
    const gEnd = view.getUint16(ibag.offset + (z + 1) * 4, true);

    let keyLo = 0;
    let keyHi = 127;
    let sampleId = -1;
    let rootOverride = -1;
    let coarseTune = globalCoarse;
    let fineTune = globalFine;
    let sampleMode = globalSampleMode;
    let attenCb = globalAttenCb;
    let releaseTc = globalReleaseTc;
    let panVal = globalPan;

    for (let g = gStart; g < Math.min(gEnd, maxIgen); g++) {
      const genOff = igen.offset + g * 4;
      const op = view.getUint16(genOff, true);
      const amtSigned = view.getInt16(genOff + 2, true);
      switch (op) {
        case GEN_KEY_RANGE:
          keyLo = bytes[genOff + 2];
          keyHi = bytes[genOff + 3];
          break;
        case GEN_PAN:
          panVal = amtSigned;
          break;
        case GEN_RELEASE_VOL_ENV:
          releaseTc = amtSigned;
          break;
        case GEN_INITIAL_ATTENUATION:
          attenCb = amtSigned;
          break;
        case GEN_COARSE_TUNE:
          coarseTune = amtSigned;
          break;
        case GEN_FINE_TUNE:
          fineTune = amtSigned;
          break;
        case GEN_SAMPLE_MODES:
          sampleMode = amtSigned;
          break;
        case GEN_OVERRIDING_ROOT_KEY:
          rootOverride = amtSigned;
          break;
        case GEN_SAMPLE_ID:
          sampleId = view.getUint16(genOff + 2, true);
          break;
        default:
          break;
      }
    }

    if (sampleId < 0) {
      if (z === iBagStart) {
        globalAttenCb = attenCb;
        globalReleaseTc = releaseTc;
        globalCoarse = coarseTune;
        globalFine = fineTune;
        globalSampleMode = sampleMode;
        globalPan = panVal;
      }
      continue;
    }
    if (sampleId >= maxShdr) continue;

    const sBase = shdr.offset + sampleId * 46;
    const sName = readAsciiZ(bytes, sBase, 20);
    const sStart = Math.max(0, Math.min(sampleCount, view.getUint32(sBase + 20, true)));
    const sEnd = Math.max(sStart, Math.min(sampleCount, view.getUint32(sBase + 24, true)));
    const lStart = Math.max(sStart, Math.min(sEnd, view.getUint32(sBase + 28, true)));
    const lEnd = Math.max(lStart, Math.min(sEnd, view.getUint32(sBase + 32, true)));
    const sRate = Math.max(8000, Math.min(96000, view.getUint32(sBase + 36, true)));
    const origPitch = bytes[sBase + 40];
    const pitchCorr = view.getInt8(sBase + 41);

    const rootKey =
      rootOverride >= 0 && rootOverride <= 127
        ? rootOverride
        : origPitch >= 0 && origPitch <= 127
          ? origPitch
          : 60;
    const tuningCents = coarseTune * 100 + fineTune + pitchCorr;
    const gainLinear = Math.max(0.05, Math.min(1.5, Math.pow(10, -attenCb / 200)));
    const releaseSeconds =
      releaseTc !== null
        ? Math.max(0.05, Math.min(2.5, Math.pow(2, releaseTc / 1200)))
        : 0.30;
    const loopEnabled = (sampleMode === 1 || sampleMode === 3) && (lEnd - lStart) > 32;

    if (sEnd > sStart + 16) {
      zones.push({
        index: zones.length,
        name: sName,
        keyLo: Math.max(0, Math.min(127, keyLo)),
        keyHi: Math.max(0, Math.min(127, keyHi)),
        rootKey,
        tuningCents,
        sampleStart: sStart,
        sampleEnd: sEnd,
        loopStart: lStart,
        loopEnd: lEnd,
        loopEnabled,
        sampleRate: sRate,
        gainLinear,
        releaseSeconds,
        pan: Math.max(-1, Math.min(1, panVal / 500)),
      });
    }
  }

  if (!zones.length) throw new Error('SF2 contains no valid sample zones');
  return new SoundFont2Bank(sfName, pcmInt16, zones);
}
