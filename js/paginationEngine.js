/**
 * Pure, deterministic single-carol repeat-aware dynamic pagination engine mirroring
 * Android's ScorePaginationEngine.kt.
 *
 * Scopes strictly to the active carol (looping seamlessly back to the start on repeat when
 * tapping past the end) and dynamically computes musical reading windows for ANY user zoom
 * level (1.0x..3.5x) and viewport aspect ratio:
 * - Phone default (~200%): walks system-by-system left-to-right across overlapping measure panes,
 *   jumping directly to written repeats & 1st/2nd endings.
 * - Landscape zoomed: packs complete musical systems into vertical bands with zero cut staves.
 * - Tablet/Desktop 100% fit: frames complete pages with cross-page repeat support.
 */

export const MIN_PAGINATION_ZOOM = 1.0;
export const MAX_PAGINATION_ZOOM = 3.5;
export const PHONE_DEFAULT_ZOOM = 2.0;
export const TABLET_DEFAULT_ZOOM = 1.0;
export const DEFAULT_PAGE_ASPECT = 612 / 792;
export const ZOOM_PRESETS = Object.freeze([1.0, 1.5, 2.0, 2.5, 3.0]);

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

export function findNearestStepIndex(steps, pageIndex, focusX, focusY, preferredSectionLabel = null) {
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
  for (const s of candidates) {
    const dx = s.focusX - focusX;
    const dy = (s.focusY - focusY) * 1.35;
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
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

function boxFitsInsideWindow(x0, x1, y0, y1, cx, cy, winW, winH, pad = 0.02) {
  return (
    x0 >= cx - winW * 0.5 - pad &&
    x1 <= cx + winW * 0.5 + pad &&
    y0 >= cy - winH * 0.5 - pad &&
    y1 <= cy + winH * 0.5 + pad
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

  for (const k of orderedKeys) {
    const col = colsMap.get(k);
    let sumX = 0;
    for (const n of col) sumX += n.nx;
    const cx = sumX / col.length;
    if (cur.length && cx < prevX - 0.22) {
      groups.push(cur);
      cur = [];
    }
    cur.push(...col);
    prevX = cx;
  }
  if (cur.length) groups.push(cur);

  return groups.map((ns, idx) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of ns) {
      if (n.nx < minX) minX = n.nx;
      if (n.nx > maxX) maxX = n.nx;
      if (n.ny < minY) minY = n.ny;
      if (n.ny > maxY) maxY = n.ny;
    }
    return {
      sysIndex: idx,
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
        });
      });
    });
  }
  return out;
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

  for (const seg of segments) {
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
        const sn = pageSegNotes.filter((n) => n.ny >= sy.y0 - 0.02 && n.ny <= sy.y1 + 0.02);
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
        });
      }
      if (!activeSystems.length) continue;

      if (winW >= 0.92 && winH >= 0.92) {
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
        });
      } else if (winW >= 0.92) {
        let i = 0;
        while (i < activeSystems.length) {
          const bandStart = i;
          const y0 = activeSystems[i].sy.y0;
          let y1 = activeSystems[i].sy.y1;
          let bx0 = activeSystems[i].sx0;
          let bx1 = activeSystems[i].sx1;
          i++;
          while (i < activeSystems.length && activeSystems[i].sy.y1 - y0 <= winH * 0.94) {
            y1 = activeSystems[i].sy.y1;
            bx0 = Math.min(bx0, activeSystems[i].sx0);
            bx1 = Math.max(bx1, activeSystems[i].sx1);
            i++;
          }
          const bandEnd = i - 1;
          const cy = clampCenter(0.5 * (y0 + y1), winH);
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
          });
        }
      } else {
        for (const { sy, sx0, sx1 } of activeSystems) {
          const xs = sliceAxis(sx0, sx1, winW);
          const sysH = sy.y1 - sy.y0;
          let cy;
          if (winH > sysH + 0.08) {
            const targetTop = Math.max(0, sy.y0 - Math.min(0.07, (winH - sysH) * 0.20));
            cy = clampCenter(targetTop + winH * 0.5, winH);
          } else {
            cy = clampCenter(0.5 * (sy.y0 + sy.y1), winH);
          }
          xs.forEach((cx, paneIdx) => {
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

      // Merge contiguous right-tail continuation (e.g. 1st Ending bar at end of staff)
      if (
        prev &&
        !isJump &&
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
          prevPrev.systemEnd === prev.systemEnd
        ) {
          const prevPrevRight = prevPrev.focusX + winW * 0.5;
          const uncoveredLeft = Math.max(prev.bx0, prevPrevRight - 0.06);
          const combinedRight = Math.max(prev.bx1, v.bx1);
          if (combinedRight - uncoveredLeft <= winW) {
            prev.focusX = clampCenter(combinedRight - winW * 0.5, winW);
            prev.bx1 = combinedRight;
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

      const sameCamera =
        prev &&
        prev.pageIndex === v.pageIndex &&
        Math.abs(prev.focusX - v.focusX) < 0.08 &&
        Math.abs(prev.focusY - v.focusY) < 0.08;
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

      if (
        prev &&
        (fullPageStationary ||
          alreadyVisibleSameSys ||
          bandStationary ||
          (sameCamera && prev.systemStart === v.systemStart && prev.systemEnd === v.systemEnd))
      ) {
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
  }));
}
