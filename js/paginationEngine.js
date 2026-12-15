/**
 * Pure, deterministic single-carol repeat-aware dynamic pagination engine mirroring
 * Android's ScorePaginationEngine.kt.
 *
 * Scopes strictly to the active carol (looping seamlessly back to the start on repeat when
 * tapping past the end) and dynamically computes musical reading windows for ANY user zoom
 * level (1.0x..3.5x) and viewport aspect ratio — with exact unfolded beat handoffs so Practice
 * Mode playback follows every window, repeat jump, and 1st/2nd ending with 100% note visibility.
 */

export const MIN_PAGINATION_ZOOM = 1.0;
export const MAX_PAGINATION_ZOOM = 3.5;
export const PHONE_DEFAULT_ZOOM = 2.0;
export const TABLET_DEFAULT_ZOOM = 1.0;
export const DEFAULT_PAGE_ASPECT = 612 / 792;
export const ZOOM_PRESETS = Object.freeze([1.0, 1.5, 2.0, 2.5, 3.0]);

export const DEFAULT_PAGINATION_MODE_ENABLED = true;
export const PAGINATION_SCROLL_STYLES = Object.freeze({
  FAST_SMOOTH: 'FAST_SMOOTH',
  INSTANT: 'INSTANT',
});
export const DEFAULT_PAGINATION_SCROLL_STYLE = PAGINATION_SCROLL_STYLES.FAST_SMOOTH;
export const FAST_SMOOTH_SCROLL_DURATION_MS = 140;
export const FAST_SMOOTH_SCROLL_EASING = 'cubic-bezier(0.18, 0.12, 0.82, 0.88)';

export function normalizePaginationScrollStyle(value) {
  return value === PAGINATION_SCROLL_STYLES.INSTANT
    ? PAGINATION_SCROLL_STYLES.INSTANT
    : PAGINATION_SCROLL_STYLES.FAST_SMOOTH;
}

export function clampPaginationZoom(zoom) {
  const n = Number(zoom);
  if (!Number.isFinite(n)) return TABLET_DEFAULT_ZOOM;
  return Math.max(MIN_PAGINATION_ZOOM, Math.min(MAX_PAGINATION_ZOOM, n));
}

export function defaultZoomForViewport(viewportWidth, viewportHeight) {
  const shortest = Math.min(viewportWidth || 0, viewportHeight || 0);
  return shortest >= 1 && shortest < 600 ? PHONE_DEFAULT_ZOOM : TABLET_DEFAULT_ZOOM;
}

export function stepZoomPreset(currentZoom, delta) {
  const clamped = clampPaginationZoom(currentZoom);
  if (delta > 0) {
    return ZOOM_PRESETS.find((z) => z > clamped + 0.08) ?? ZOOM_PRESETS[ZOOM_PRESETS.length - 1];
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) {
    if (ZOOM_PRESETS[i] < clamped - 0.08) return ZOOM_PRESETS[i];
  }
  return ZOOM_PRESETS[0];
}

export function computeWindowFraction(viewportWidth, viewportHeight, zoom, pageAspect = DEFAULT_PAGE_ASPECT) {
  if (!viewportWidth || !viewportHeight || viewportWidth <= 0 || viewportHeight <= 0) {
    return { widthFraction: 1, heightFraction: 1 };
  }
  const safeZoom = clampPaginationZoom(zoom);
  const safeAspect = pageAspect > 0.1 ? pageAspect : DEFAULT_PAGE_ASPECT;
  let pageW;
  let pageH;
  if (viewportWidth / viewportHeight > safeAspect) {
    pageH = viewportHeight;
    pageW = viewportHeight * safeAspect;
  } else {
    pageW = viewportWidth;
    pageH = viewportWidth / safeAspect;
  }
  return {
    widthFraction: Math.max(0.15, Math.min(1, viewportWidth / Math.max(1, pageW * safeZoom))),
    heightFraction: Math.max(0.15, Math.min(1, viewportHeight / Math.max(1, pageH * safeZoom))),
  };
}

export function computeCameraTranslation(focusX, focusY, zoom, pageWidth, pageHeight, availWidth, availHeight) {
  const safeZoom = clampPaginationZoom(zoom);
  if (safeZoom <= 1.01) return { tx: 0, ty: 0 };
  const scaledW = pageWidth * safeZoom;
  const scaledH = pageHeight * safeZoom;
  const maxTx = Math.max(0, (scaledW - availWidth) / 2);
  const maxTy = Math.max(0, (scaledH - availHeight) / 2);
  const rawTx = -(focusX - 0.5) * scaledW;
  const rawTy = -(focusY - 0.5) * scaledH;
  return {
    tx: Math.max(-maxTx, Math.min(maxTx, rawTx)),
    ty: Math.max(-maxTy, Math.min(maxTy, rawTy)),
  };
}

export function computeFocusFromTranslation(tx, ty, zoom, pageWidth, pageHeight) {
  const safeZoom = clampPaginationZoom(zoom);
  const scaledW = Math.max(1, pageWidth * safeZoom);
  const scaledH = Math.max(1, pageHeight * safeZoom);
  return {
    focusX: Math.max(0, Math.min(1, 0.5 - tx / scaledW)),
    focusY: Math.max(0, Math.min(1, 0.5 - ty / scaledH)),
  };
}

export function formatStepPositionLabel(step) {
  if (!step || !step.highlightActiveBand) return '';
  if (step.systemStart === step.systemEnd && step.paneCount > 1) {
    return `Sys ${step.systemStart + 1} • ${step.paneNumber}/${step.paneCount}`;
  }
  if (step.systemStart === step.systemEnd) {
    return `Sys ${step.systemStart + 1}`;
  }
  return `Sys ${step.systemStart + 1}–${step.systemEnd + 1}`;
}

export function formatStepContextLabel(step) {
  if (!step) return '';
  const sec = (step.sectionLabel || '').trim();
  const pos = formatStepPositionLabel(step);
  if (sec && pos) return `${pos} • ${sec}`;
  if (sec) return sec;
  if (pos) return pos;
  if (step.hasInternalRepeat) return 'Repeats on page';
  return '';
}

export function formatStepPreviewLabel(step, fromPageIndex) {
  if (!step) return '';
  const prefix = step.isRepeatJump ? '↩ ' : '';
  const pagePart = step.pageIndex !== fromPageIndex ? `p.${step.pageIndex + 1}` : '';
  const pos = formatStepPositionLabel(step);
  let locPart;
  if (pagePart && pos) locPart = `${pagePart} ${pos}`;
  else if (pagePart) locPart = pagePart;
  else if (pos) locPart = pos;
  else locPart = `p.${step.pageIndex + 1}`;

  const sec = (step.sectionLabel || '').trim();
  return sec ? `${prefix}${locPart} (${sec})` : `${prefix}${locPart}`;
}

export function tapDirectionForNormalizedX(nx) {
  return nx < 0.30 ? -1 : 1;
}

export function findStepIndexForUnfoldedBeat(steps, unfoldedBeat) {
  if (!steps || !steps.length) return 0;
  let best = 0;
  for (let i = 0; i < steps.length; i++) {
    if (unfoldedBeat >= steps[i].unfoldedStartBeat - 0.02) {
      best = i;
    } else {
      break;
    }
  }
  return best;
}

export function nextStepInCarol(currentIndex, passNumber, delta, totalSteps) {
  if (!totalSteps || totalSteps <= 0) return null;
  const safeIdx = Math.max(0, Math.min(totalSteps - 1, currentIndex));
  const safePass = Math.max(1, passNumber || 1);
  if (delta > 0) {
    if (safeIdx + 1 < totalSteps) {
      return { stepIndex: safeIdx + 1, passNumber: safePass, wrappedToStart: false, wrappedBackward: false };
    }
    return { stepIndex: 0, passNumber: safePass + 1, wrappedToStart: true, wrappedBackward: false };
  }
  if (delta < 0) {
    if (safeIdx > 0) {
      return { stepIndex: safeIdx - 1, passNumber: safePass, wrappedToStart: false, wrappedBackward: false };
    }
    if (safePass > 1) {
      return { stepIndex: totalSteps - 1, passNumber: safePass - 1, wrappedToStart: false, wrappedBackward: true };
    }
    return null;
  }
  return null;
}

export function findNearestStepIndex(
  steps,
  pageIndex,
  focusX,
  focusY,
  preferredSectionLabel = null,
  preferredSystemStart = null
) {
  if (!steps || !steps.length) return 0;
  const onPage = steps.filter((s) => s.pageIndex === pageIndex);
  if (!onPage.length) return 0;

  let candidates = onPage;
  const pref = (preferredSectionLabel || '').trim().toLowerCase();
  if (pref) {
    const matching = onPage.filter((s) => (s.sectionLabel || '').trim().toLowerCase() === pref);
    if (matching.length) candidates = matching;
  }

  let best = candidates[0];
  let bestDist = Infinity;
  let bestSysDelta = Infinity;
  for (const s of candidates) {
    const dx = s.focusX - focusX;
    const dy = (s.focusY - focusY) * 1.35;
    const dist = Math.hypot(dx, dy);
    const sysDelta = preferredSystemStart != null ? Math.abs(s.systemStart - preferredSystemStart) : 0;
    const isBetter = (
      preferredSystemStart != null &&
      Math.abs(dist - bestDist) <= 0.004 &&
      sysDelta !== bestSysDelta
    )
      ? sysDelta < bestSysDelta
      : dist < bestDist;
    if (isBetter) {
      bestDist = dist;
      bestSysDelta = sysDelta;
      best = s;
    }
  }
  return best.stepIndex;
}

function clampCenter(value, winSize) {
  if (winSize >= 0.999) return 0.5;
  const half = winSize * 0.5;
  return Math.max(half, Math.min(1 - half, value));
}

function sliceAxis(a0, a1, winSize) {
  if (winSize >= 0.92) return [0.5];
  if (a1 - a0 <= winSize - 0.01) {
    return [clampCenter(0.5 * (a0 + a1), winSize)];
  }
  const minOverlap = Math.min(0.06, winSize * 0.14);
  const stepMax = Math.max(0.12, winSize - minOverlap);
  const span = a1 - a0;
  const panes = Math.max(2, Math.ceil((span - winSize) / stepMax) + 1);
  const startC = clampCenter(a0 + winSize * 0.5, winSize);
  const endC = clampCenter(a1 - winSize * 0.5, winSize);
  if (endC <= startC + 0.03) {
    return [0.5 * (startC + endC)];
  }
  const out = [];
  for (let i = 0; i < panes; i++) {
    out.push(startC + ((endC - startC) * i) / (panes - 1));
  }
  return out;
}

function boxFitsInsideWindow(x0, x1, y0, y1, cx, cy, winW, winH) {
  return (
    x0 >= cx - winW * 0.5 &&
    x1 <= cx + winW * 0.5 &&
    y0 >= cy - winH * 0.5 &&
    y1 <= cy + winH * 0.5
  );
}

function detectPageSystems(pageNotes) {
  const colsMap = new Map();
  for (const n of pageNotes) {
    const key = Math.round(n.startBeat * 100);
    let arr = colsMap.get(key);
    if (!arr) {
      arr = [];
      colsMap.set(key, arr);
    }
    arr.push(n);
  }
  const orderedKeys = Array.from(colsMap.keys()).sort((a, b) => a - b);
  const groups = [];
  let cur = [];
  let prevX = -1;
  let prevY = -1;

  for (const k of orderedKeys) {
    const col = colsMap.get(k);
    let sumX = 0;
    let sumY = 0;
    for (const n of col) {
      sumX += n.nx;
      sumY += n.ny;
    }
    const cx = sumX / col.length;
    const cy = sumY / col.length;
    if (cur.length && (cx < prevX - 0.22 || (cy > prevY + 0.14 && cx < prevX - 0.05))) {
      groups.push(cur);
      cur = [];
    }
    cur.push(...col);
    prevX = cx;
    prevY = cy;
  }
  if (cur.length) groups.push(cur);

  return groups.map((ns, idx) => {
    const noteIds = new Set();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of ns) {
      noteIds.add(n.id);
      if (n.nx < minX) minX = n.nx;
      if (n.nx > maxX) maxX = n.nx;
      if (n.ny < minY) minY = n.ny;
      if (n.ny > maxY) maxY = n.ny;
    }
    return {
      sysIndex: idx,
      noteIds,
      x0: Math.max(0.03, minX - 0.06),
      x1: Math.min(0.97, maxX + 0.04),
      y0: Math.max(0.02, minY - 0.045),
      y1: Math.min(0.98, maxY + 0.045),
    };
  });
}

function applyMergedLabel(prev, segLabel, visitLabel, isEndingLabel, isRepeatSeg, sawFirstEnding) {
  if (isRepeatSeg || isEndingLabel) {
    prev.hasInternalRepeat = true;
  }
  const lower = segLabel.toLowerCase();
  if (lower.includes('1st')) {
    if (!prev.sectionLabel) prev.sectionLabel = segLabel;
    return true;
  }
  if (lower.includes('2nd')) {
    if (sawFirstEnding) {
      prev.sectionLabel = '';
      prev.hasInternalRepeat = true;
    } else {
      prev.sectionLabel = segLabel;
    }
    return false;
  }
  if (visitLabel && !prev.sectionLabel && !prev.hasInternalRepeat) {
    prev.sectionLabel = visitLabel;
  }
  return sawFirstEnding;
}

function buildFallbackGridSteps(carol, pages, winW, winH, isZoomed) {
  const ys = sliceAxis(0.05, 0.95, winH);
  const xs = sliceAxis(0.05, 0.95, winW);
  const out = [];
  for (const p of pages) {
    ys.forEach((cy, rowIdx) => {
      const bandY0 = Math.max(0, Math.min(1, cy - winH * 0.5));
      const bandY1 = Math.max(0, Math.min(1, cy + winH * 0.5));
      xs.forEach((cx, colIdx) => {
        out.push({
          pageIndex: p,
          focusX: cx,
          focusY: cy,
          bx0: Math.max(0, cx - winW * 0.5),
          bx1: Math.min(1, cx + winW * 0.5),
          bandY0,
          bandY1,
          highlightActiveBand: isZoomed && ys.length > 1,
          systemStart: rowIdx,
          systemEnd: rowIdx,
          paneNumber: colIdx + 1,
          paneCount: xs.length,
          sectionLabel: !carol && p === 0 ? 'Cover' : '',
          isRepeatJump: false,
          hasInternalRepeat: false,
          unfoldedStartBeat: 0,
          unfoldedEndBeat: 0,
          segNotes: [],
          segWrittenStart: 0,
          segUnfoldedStart: 0,
        });
      });
    });
  }
  return out;
}

function minNoteStart(notes) {
  let m = Infinity;
  for (const n of notes) if (n.startBeat < m) m = n.startBeat;
  return m;
}

function maxNoteEnd(notes) {
  let m = -Infinity;
  for (const n of notes) {
    const e = n.endBeat != null ? n.endBeat : n.startBeat + (n.durationBeats || 0);
    if (e > m) m = e;
  }
  return m;
}

function buildScoreWindowSteps(carol, score, winW, winH, isZoomed) {
  const notesByPage = new Map();
  for (const n of score.notes) {
    let arr = notesByPage.get(n.pageIndex);
    if (!arr) {
      arr = [];
      notesByPage.set(n.pageIndex, arr);
    }
    arr.push(n);
  }
  const systemsByPage = new Map();
  for (const [p, ns] of notesByPage.entries()) {
    systemsByPage.set(p, detectPageSystems(ns));
  }

  const segments = score.effectiveSegments || [];
  const steps = [];
  let sawFirstEndingOnLastStep = false;
  let unfoldedCursor = 0;

  for (const seg of segments) {
    const segLen = Math.max(0, seg.writtenEndBeat - seg.writtenStartBeat);
    const segUnfoldedStart = unfoldedCursor;
    unfoldedCursor += segLen;

    const segNotes = score.notes.filter(
      (n) => n.startBeat >= seg.writtenStartBeat - 0.01 && n.startBeat < seg.writtenEndBeat - 0.01
    );
    if (!segNotes.length) continue;

    const segLabel = (seg.label || '').trim();
    const segLower = segLabel.toLowerCase();
    const isEndingLabel = segLower.includes('ending');
    const isRepeatSeg = segLower === 'repeat';

    const segPages = Array.from(new Set(segNotes.map((n) => n.pageIndex))).sort((a, b) => a - b);
    const segVisits = [];

    for (const p of segPages) {
      const pageSystems = systemsByPage.get(p) || [];
      const pageSegNotes = segNotes.filter((n) => n.pageIndex === p);
      const activeSystems = [];

      for (const sy of pageSystems) {
        const sn = pageSegNotes.filter((n) => sy.noteIds.has(n.id));
        if (!sn.length) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        for (const n of sn) {
          if (n.nx < minX) minX = n.nx;
          if (n.nx > maxX) maxX = n.nx;
        }
        activeSystems.push({
          sy,
          sx0: Math.max(0.03, minX - 0.06),
          sx1: Math.min(0.97, maxX + 0.04),
          notes: sn,
        });
      }
      if (!activeSystems.length) continue;

      if (winW >= 0.92 && winH >= 0.92) {
        const allNotes = activeSystems.flatMap((a) => a.notes);
        const ub0 = segUnfoldedStart + Math.max(0, minNoteStart(allNotes) - seg.writtenStartBeat);
        const ub1 = segUnfoldedStart + Math.min(segLen, maxNoteEnd(allNotes) - seg.writtenStartBeat);
        segVisits.push({
          pageIndex: p,
          focusX: 0.5,
          focusY: 0.5,
          bx0: Math.min(...activeSystems.map((a) => a.sx0)),
          bx1: Math.max(...activeSystems.map((a) => a.sx1)),
          bandY0: activeSystems[0].sy.y0,
          bandY1: activeSystems[activeSystems.length - 1].sy.y1,
          highlightActiveBand: false,
          systemStart: activeSystems[0].sy.sysIndex,
          systemEnd: activeSystems[activeSystems.length - 1].sy.sysIndex,
          paneNumber: 1,
          paneCount: 1,
          unfoldedStartBeat: ub0,
          unfoldedEndBeat: ub1,
          segNotes: allNotes,
          segWrittenStart: seg.writtenStartBeat,
          segUnfoldedStart,
        });
      } else if (winW >= 0.92) {
        let i = 0;
        while (i < activeSystems.length) {
          const bandStart = i;
          const y0 = activeSystems[i].sy.y0;
          let y1 = activeSystems[i].sy.y1;
          let bx0 = activeSystems[i].sx0;
          let bx1 = activeSystems[i].sx1;
          const bandNotes = [...activeSystems[i].notes];
          i++;
          while (i < activeSystems.length && activeSystems[i].sy.y1 - y0 <= winH * 0.94) {
            y1 = activeSystems[i].sy.y1;
            bx0 = Math.min(bx0, activeSystems[i].sx0);
            bx1 = Math.max(bx1, activeSystems[i].sx1);
            bandNotes.push(...activeSystems[i].notes);
            i++;
          }
          const bandEnd = i - 1;
          const cy = clampCenter(0.5 * (y0 + y1), winH);
          const ub0 = segUnfoldedStart + Math.max(0, minNoteStart(bandNotes) - seg.writtenStartBeat);
          const ub1 = segUnfoldedStart + Math.min(segLen, maxNoteEnd(bandNotes) - seg.writtenStartBeat);
          segVisits.push({
            pageIndex: p,
            focusX: 0.5,
            focusY: cy,
            bx0,
            bx1,
            bandY0: y0,
            bandY1: y1,
            highlightActiveBand: isZoomed && y1 - y0 < 0.78,
            systemStart: activeSystems[bandStart].sy.sysIndex,
            systemEnd: activeSystems[bandEnd].sy.sysIndex,
            paneNumber: 1,
            paneCount: 1,
            unfoldedStartBeat: ub0,
            unfoldedEndBeat: ub1,
            segNotes: bandNotes,
            segWrittenStart: seg.writtenStartBeat,
            segUnfoldedStart,
          });
        }
      } else {
        for (const { sy, sx0, sx1, notes: sn } of activeSystems) {
          const xs = sliceAxis(sx0, sx1, winW);
          const sysH = sy.y1 - sy.y0;
          let cy;
          if (winH > sysH + 0.08) {
            const targetTop = Math.max(0, sy.y0 - Math.min(0.07, (winH - sysH) * 0.20));
            cy = clampCenter(targetTop + winH * 0.5, winH);
          } else {
            cy = clampCenter(0.5 * (sy.y0 + sy.y1), winH);
          }
          const sysUb0 = segUnfoldedStart + Math.max(0, minNoteStart(sn) - seg.writtenStartBeat);
          const sysUb1 = segUnfoldedStart + Math.min(segLen, maxNoteEnd(sn) - seg.writtenStartBeat);

          xs.forEach((cx, paneIdx) => {
            const leftCut = paneIdx === 0 ? -1 : Math.max(cx - winW * 0.5 + 0.01, 0.5 * (xs[paneIdx - 1] + cx));
            const rightCut = paneIdx === xs.length - 1 ? 2 : Math.min(cx + winW * 0.5 - 0.01, 0.5 * (cx + xs[paneIdx + 1]));
            const paneNotes = sn.filter((n) => n.nx >= leftCut && n.nx < rightCut);
            const ub0 = paneNotes.length
              ? segUnfoldedStart + Math.max(0, minNoteStart(paneNotes) - seg.writtenStartBeat)
              : sysUb0 + ((sysUb1 - sysUb0) * paneIdx) / xs.length;
            const ub1 = paneNotes.length
              ? segUnfoldedStart + Math.min(segLen, maxNoteEnd(paneNotes) - seg.writtenStartBeat)
              : sysUb0 + ((sysUb1 - sysUb0) * (paneIdx + 1)) / xs.length;

            segVisits.push({
              pageIndex: p,
              focusX: cx,
              focusY: cy,
              bx0: Math.max(sx0, cx - winW * 0.5),
              bx1: Math.min(sx1, cx + winW * 0.5),
              bandY0: sy.y0,
              bandY1: sy.y1,
              highlightActiveBand: isZoomed && sysH < 0.78,
              systemStart: sy.sysIndex,
              systemEnd: sy.sysIndex,
              paneNumber: paneIdx + 1,
              paneCount: xs.length,
              unfoldedStartBeat: ub0,
              unfoldedEndBeat: ub1,
              segNotes: sn,
              segWrittenStart: seg.writtenStartBeat,
              segUnfoldedStart,
            });
          });
        }
      }
    }

    for (let visitIdx = 0; visitIdx < segVisits.length; visitIdx++) {
      const v = segVisits[visitIdx];
      const visitLabel = isEndingLabel && visitIdx > 0 ? '' : segLabel;
      const prev = steps.length ? steps[steps.length - 1] : null;

      let isJump = false;
      if (prev) {
        if (v.pageIndex < prev.pageIndex) isJump = true;
        else if (v.pageIndex === prev.pageIndex && v.systemStart < prev.systemStart) isJump = true;
        else if (
          v.pageIndex === prev.pageIndex &&
          v.systemStart === prev.systemStart &&
          v.focusX < prev.focusX - 0.14
        ) {
          isJump = true;
        }
      }

      // Merge contiguous same-system right-tail continuation ONLY across forward panes (never repeat jumps)
      if (
        prev &&
        !isJump &&
        !prev.isRepeatJump &&
        winW < 0.92 &&
        prev.pageIndex === v.pageIndex &&
        prev.systemStart === v.systemStart &&
        prev.systemEnd === v.systemEnd &&
        steps.length >= 2
      ) {
        const prevPrev = steps[steps.length - 2];
        if (
          prevPrev.pageIndex === prev.pageIndex &&
          prevPrev.systemStart === prev.systemStart &&
          prevPrev.systemEnd === prev.systemEnd &&
          prevPrev.focusX < prev.focusX
        ) {
          const prevPrevRight = prevPrev.focusX + winW * 0.5;
          const uncoveredLeft = Math.max(prev.bx0, prevPrevRight - 0.06);
          const combinedRight = Math.max(prev.bx1, v.bx1);
          if (combinedRight - uncoveredLeft <= winW) {
            const newCx = clampCenter(combinedRight - winW * 0.5, winW);
            prev.focusX = newCx;
            prev.bx1 = combinedRight;
            prev.unfoldedEndBeat = Math.max(prev.unfoldedEndBeat, v.unfoldedEndBeat);
            const newCut = Math.max(newCx - winW * 0.5 + 0.01, 0.5 * (prevPrev.focusX + newCx));
            const lateNotes = prev.segNotes.filter((n) => n.nx >= newCut);
            if (lateNotes.length) {
              prev.unfoldedStartBeat = prev.segUnfoldedStart + Math.max(0, minNoteStart(lateNotes) - prev.segWrittenStart);
            }
            sawFirstEndingOnLastStep = applyMergedLabel(
              prev,
              segLabel,
              visitLabel,
              isEndingLabel,
              isRepeatSeg,
              sawFirstEndingOnLastStep
            );
            continue;
          }
        }
      }

      const alreadyVisibleSameSys =
        prev &&
        prev.pageIndex === v.pageIndex &&
        prev.systemStart === v.systemStart &&
        !isJump &&
        boxFitsInsideWindow(v.bx0, v.bx1, v.bandY0, v.bandY1, prev.focusX, prev.focusY, winW, winH);
      const fullPageStationary = prev && prev.pageIndex === v.pageIndex && winW >= 0.92 && winH >= 0.92;
      const bandStationary =
        prev &&
        prev.pageIndex === v.pageIndex &&
        winW >= 0.92 &&
        !isJump &&
        Math.abs(prev.focusY - v.focusY) < 0.08;

      if (prev && (fullPageStationary || alreadyVisibleSameSys || bandStationary)) {
        prev.unfoldedEndBeat = Math.max(prev.unfoldedEndBeat, v.unfoldedEndBeat);
        sawFirstEndingOnLastStep = applyMergedLabel(
          prev,
          segLabel,
          visitLabel,
          isEndingLabel,
          isRepeatSeg,
          sawFirstEndingOnLastStep
        );
        continue;
      }

      sawFirstEndingOnLastStep = segLower.includes('1st');
      steps.push({
        ...v,
        sectionLabel: visitLabel,
        isRepeatJump: isJump,
        hasInternalRepeat: false,
      });
    }
  }

  if (!steps.length) {
    const pages = [];
    for (let p = carol.startPageIndex; p <= carol.endPageIndex; p++) pages.push(p);
    return buildFallbackGridSteps(carol, pages, winW, winH, isZoomed);
  }

  for (let i = 1; i < steps.length; i++) {
    if (steps[i].unfoldedStartBeat < steps[i - 1].unfoldedStartBeat) {
      steps[i].unfoldedStartBeat = steps[i - 1].unfoldedStartBeat;
    }
  }
  return steps;
}

export function buildCarolPaginationSequence({
  carol,
  fallbackPageIndex = 0,
  score = null,
  zoom = PHONE_DEFAULT_ZOOM,
  viewportWidth = 395,
  viewportHeight = 680,
  pageAspect = DEFAULT_PAGE_ASPECT,
}) {
  const { widthFraction: winW, heightFraction: winH } = computeWindowFraction(
    viewportWidth,
    viewportHeight,
    zoom,
    pageAspect
  );
  const isZoomed = clampPaginationZoom(zoom) > 1.06 && (winW < 0.94 || winH < 0.94);

  let rawSteps;
  if (carol && score && score.notes && score.notes.length) {
    rawSteps = buildScoreWindowSteps(carol, score, winW, winH, isZoomed);
  } else {
    const pages = [];
    if (carol) {
      for (let p = carol.startPageIndex; p <= carol.endPageIndex; p++) pages.push(p);
    } else {
      pages.push(Math.max(0, fallbackPageIndex));
    }
    rawSteps = buildFallbackGridSteps(carol, pages, winW, winH, isZoomed);
  }

  const total = Math.max(1, rawSteps.length);
  return rawSteps.map((raw, idx) => ({
    stepIndex: idx,
    pageIndex: raw.pageIndex,
    focusX: raw.focusX,
    focusY: raw.focusY,
    activeBandY0: raw.bandY0,
    activeBandY1: raw.bandY1,
    highlightActiveBand: raw.highlightActiveBand,
    systemStart: raw.systemStart,
    systemEnd: raw.systemEnd,
    paneNumber: raw.paneNumber,
    paneCount: raw.paneCount,
    carolId: carol?.id || null,
    carolTitle: carol?.title || null,
    sectionLabel: raw.sectionLabel,
    isRepeatJump: raw.isRepeatJump,
    hasInternalRepeat: raw.hasInternalRepeat,
    carolStepNumber: idx + 1,
    carolStepCount: total,
    unfoldedStartBeat: raw.unfoldedStartBeat,
    unfoldedEndBeat: raw.unfoldedEndBeat,
  }));
}
