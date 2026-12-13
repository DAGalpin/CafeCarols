/**
 * Pure, deterministic repeat-aware pagination engine mirroring Android's ScorePaginationEngine.kt.
 *
 * Builds an unfolded performance step list across the songbook PDF in either:
 * - FULL_PAGE: One full page per tap, honoring cross-page repeats & 1st/2nd endings.
 * - HALF_PAGE: Top-Half / Bottom-Half reading bands per page, honoring both cross-page
 *   and intra-page repeats while automatically skipping blank printing spacer pages.
 */

export const PAGINATION_VIEW_MODES = Object.freeze({
  FULL_PAGE: 'FULL_PAGE',
  HALF_PAGE: 'HALF_PAGE',
});

export const PAGE_VIEW_SLICES = Object.freeze({
  FULL: 'FULL',
  TOP: 'TOP',
  BOTTOM: 'BOTTOM',
});

const SLICE_LABELS = Object.freeze({
  [PAGE_VIEW_SLICES.FULL]: 'Full Page',
  [PAGE_VIEW_SLICES.TOP]: 'Top Half',
  [PAGE_VIEW_SLICES.BOTTOM]: 'Bottom Half',
});

export function sliceLabel(slice) {
  return SLICE_LABELS[slice] || 'Full Page';
}

export function formatStepContextLabel(step) {
  if (!step) return '';
  const sec = (step.sectionLabel || '').trim();
  if (sec && step.slice !== PAGE_VIEW_SLICES.FULL) {
    return `${sliceLabel(step.slice)} • ${sec}`;
  }
  if (sec) return sec;
  if (step.slice !== PAGE_VIEW_SLICES.FULL) return sliceLabel(step.slice);
  if (step.hasInternalRepeat) return 'Repeats on page';
  return '';
}

export function formatStepPreviewLabel(step, fromCarolId) {
  if (!step) return '';
  const prefix = step.isRepeatJump ? '↩ ' : '';
  if (step.carolId && step.carolId !== fromCarolId && step.carolTitle) {
    return `${prefix}${step.carolTitle}`;
  }
  const pagePart = `p.${step.pageIndex + 1}`;
  let slicePart = pagePart;
  if (step.slice === PAGE_VIEW_SLICES.TOP) slicePart = `${pagePart} Top`;
  else if (step.slice === PAGE_VIEW_SLICES.BOTTOM) slicePart = `${pagePart} Bottom`;

  const sec = (step.sectionLabel || '').trim();
  return sec ? `${prefix}${slicePart} (${sec})` : `${prefix}${slicePart}`;
}

export function tapDirectionForNormalizedX(nx) {
  return nx < 0.30 ? -1 : 1;
}

export function nextStepIndex(currentIndex, delta, totalSteps) {
  if (!totalSteps || totalSteps <= 0) return null;
  const clamped = Math.max(0, Math.min(totalSteps - 1, currentIndex));
  const target = clamped + delta;
  return target >= 0 && target < totalSteps ? target : null;
}

export function findStepIndexForPage(steps, pageIndex, preferredSlice = null) {
  if (!steps || !steps.length) return 0;
  if (preferredSlice) {
    const exact = steps.findIndex((s) => s.pageIndex === pageIndex && s.slice === preferredSlice);
    if (exact >= 0) return exact;
  }
  const firstOnPage = steps.findIndex((s) => s.pageIndex === pageIndex);
  if (firstOnPage >= 0) return firstOnPage;
  const nextAfter = steps.findIndex((s) => s.pageIndex > pageIndex);
  return nextAfter >= 0 ? nextAfter : steps.length - 1;
}

export function alignStepIndex(steps, pageIndex, previousStep = null) {
  if (!steps || !steps.length) return 0;
  if (previousStep && previousStep.pageIndex === pageIndex) {
    const prevSec = (previousStep.sectionLabel || '').trim().toLowerCase();
    if (prevSec) {
      const matchLabel = steps.findIndex(
        (s) => s.pageIndex === pageIndex && (s.sectionLabel || '').trim().toLowerCase() === prevSec
      );
      if (matchLabel >= 0) return matchLabel;
    }
    const matchSlice = steps.findIndex(
      (s) => s.pageIndex === pageIndex && s.slice === previousStep.slice
    );
    if (matchSlice >= 0) return matchSlice;
  }
  return findStepIndexForPage(steps, pageIndex);
}

function computePageSplitY(notes) {
  const byPage = new Map();
  for (const n of notes) {
    let arr = byPage.get(n.pageIndex);
    if (!arr) {
      arr = [];
      byPage.set(n.pageIndex, arr);
    }
    arr.push(n.ny);
  }
  const result = new Map();
  for (const [pageIdx, ys] of byPage.entries()) {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const y of ys) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    result.set(pageIdx, maxY - minY < 0.25 ? 1.0 : 0.5 * (minY + maxY));
  }
  return result;
}

function buildStepsForCarol(carol, score, mode) {
  const pageRange = [];
  for (let p = carol.startPageIndex; p <= carol.endPageIndex; p++) {
    pageRange.push(p);
  }

  if (!score || !score.notes || !score.notes.length) {
    if (mode === PAGINATION_VIEW_MODES.FULL_PAGE) {
      return pageRange.map((p) => ({
        pageIndex: p,
        slice: PAGE_VIEW_SLICES.FULL,
        carolId: carol.id,
        carolTitle: carol.title,
        sectionLabel: '',
        isRepeatJump: false,
        hasInternalRepeat: false,
      }));
    }
    const out = [];
    for (const p of pageRange) {
      out.push({
        pageIndex: p,
        slice: PAGE_VIEW_SLICES.TOP,
        carolId: carol.id,
        carolTitle: carol.title,
        sectionLabel: '',
        isRepeatJump: false,
        hasInternalRepeat: false,
      });
      out.push({
        pageIndex: p,
        slice: PAGE_VIEW_SLICES.BOTTOM,
        carolId: carol.id,
        carolTitle: carol.title,
        sectionLabel: '',
        isRepeatJump: false,
        hasInternalRepeat: false,
      });
    }
    return out;
  }

  const splitYByPage = computePageSplitY(score.notes);
  const segments = score.effectiveSegments || [];
  const steps = [];
  let sawFirstEndingOnLastStep = false;

  for (const seg of segments) {
    const segNotes = score.notes.filter(
      (n) => n.startBeat >= seg.writtenStartBeat - 0.01 && n.startBeat < seg.writtenEndBeat - 0.01
    );
    if (!segNotes.length) continue;

    // Strictly monotonic (ascending) page & half visits within each written segment;
    // backward repeat jumps ONLY happen across segment transitions.
    const segPages = Array.from(new Set(segNotes.map((n) => n.pageIndex))).sort((a, b) => a - b);
    const segVisits = [];

    for (const p of segPages) {
      if (mode === PAGINATION_VIEW_MODES.FULL_PAGE) {
        segVisits.push({ pageIndex: p, slice: PAGE_VIEW_SLICES.FULL });
      } else {
        const cols = new Map();
        for (const n of segNotes) {
          if (n.pageIndex !== p) continue;
          const key = Math.round(n.startBeat * 100);
          let arr = cols.get(key);
          if (!arr) {
            arr = [];
            cols.set(key, arr);
          }
          arr.push(n.ny);
        }
        const colMedians = [];
        for (const ys of cols.values()) {
          let sum = 0;
          for (const y of ys) sum += y;
          colMedians.push(sum / ys.length);
        }
        const sy = splitYByPage.has(p) ? splitYByPage.get(p) : 0.50;
        const hasTop = colMedians.some((y) => y <= sy + 0.02);
        const hasBot = colMedians.some((y) => y > sy + 0.02);
        if (hasTop) segVisits.push({ pageIndex: p, slice: PAGE_VIEW_SLICES.TOP });
        if (hasBot) segVisits.push({ pageIndex: p, slice: PAGE_VIEW_SLICES.BOTTOM });
      }
    }

    const segLabel = (seg.label || '').trim();
    const segLabelLower = segLabel.toLowerCase();
    const isEndingLabel = segLabelLower.includes('ending');

    for (let visitIdx = 0; visitIdx < segVisits.length; visitIdx++) {
      const { pageIndex: p, slice: sl } = segVisits[visitIdx];
      const visitLabel = isEndingLabel && visitIdx > 0 ? '' : segLabel;

      const prev = steps.length ? steps[steps.length - 1] : null;
      if (prev && prev.pageIndex === p && prev.slice === sl) {
        if (segLabelLower === 'repeat' || isEndingLabel) {
          prev.hasInternalRepeat = true;
        }
        if (segLabelLower.includes('1st')) {
          sawFirstEndingOnLastStep = true;
          if (!prev.sectionLabel) prev.sectionLabel = segLabel;
        } else if (segLabelLower.includes('2nd')) {
          if (sawFirstEndingOnLastStep) {
            prev.sectionLabel = '';
            prev.hasInternalRepeat = true;
          } else {
            prev.sectionLabel = segLabel;
          }
        } else if (visitLabel && !prev.sectionLabel && !prev.hasInternalRepeat) {
          prev.sectionLabel = visitLabel;
        }
        continue;
      }

      let isJump = false;
      if (prev) {
        const prevOrd = prev.pageIndex * 2 + (prev.slice === PAGE_VIEW_SLICES.BOTTOM ? 1 : 0);
        const curOrd = p * 2 + (sl === PAGE_VIEW_SLICES.BOTTOM ? 1 : 0);
        isJump = curOrd < prevOrd;
      }

      sawFirstEndingOnLastStep = segLabelLower.includes('1st');
      steps.push({
        pageIndex: p,
        slice: sl,
        carolId: carol.id,
        carolTitle: carol.title,
        sectionLabel: visitLabel,
        isRepeatJump: isJump,
        hasInternalRepeat: false,
      });
    }
  }

  if (!steps.length) {
    return pageRange.map((p) => ({
      pageIndex: p,
      slice: PAGE_VIEW_SLICES.FULL,
      carolId: carol.id,
      carolTitle: carol.title,
      sectionLabel: '',
      isRepeatJump: false,
      hasInternalRepeat: false,
    }));
  }
  return steps;
}

export function buildPaginationSequence(doc, scoresByCarolId, mode = PAGINATION_VIEW_MODES.FULL_PAGE) {
  if (!doc || !doc.pageCount) return [];
  const scoresMap = scoresByCarolId instanceof Map ? scoresByCarolId : new Map();
  const carols = doc.carols || [];
  const carolByStart = new Map();
  const coveredPages = new Set();

  for (const c of carols) {
    carolByStart.set(c.startPageIndex, c);
    for (let p = c.startPageIndex; p <= c.endPageIndex; p++) {
      coveredPages.add(p);
    }
  }

  const rawSteps = [];
  let page = 0;
  while (page < doc.pageCount) {
    const carol = carolByStart.get(page);
    if (carol) {
      const score = scoresMap.get(carol.id) || null;
      const carolSteps = buildStepsForCarol(carol, score, mode);
      rawSteps.push(...carolSteps);
      page = Math.max(page + 1, carol.endPageIndex + 1);
    } else if (!coveredPages.has(page)) {
      let label = '';
      if (doc.isBundledDefault && page === 0) label = 'Cover';
      else if (doc.isBundledDefault && page === 1) label = 'Table of Contents';
      else if (doc.isBundledDefault && page === doc.pageCount - 1) label = 'Back Cover';

      if (mode === PAGINATION_VIEW_MODES.HALF_PAGE && !doc.isBundledDefault) {
        rawSteps.push({
          pageIndex: page,
          slice: PAGE_VIEW_SLICES.TOP,
          carolId: null,
          carolTitle: null,
          sectionLabel: label,
          isRepeatJump: false,
          hasInternalRepeat: false,
        });
        rawSteps.push({
          pageIndex: page,
          slice: PAGE_VIEW_SLICES.BOTTOM,
          carolId: null,
          carolTitle: null,
          sectionLabel: label,
          isRepeatJump: false,
          hasInternalRepeat: false,
        });
      } else {
        rawSteps.push({
          pageIndex: page,
          slice: PAGE_VIEW_SLICES.FULL,
          carolId: null,
          carolTitle: null,
          sectionLabel: label,
          isRepeatJump: false,
          hasInternalRepeat: false,
        });
      }
      page++;
    } else {
      page++;
    }
  }

  const totalsByCarol = new Map();
  for (const r of rawSteps) {
    if (r.carolId) {
      totalsByCarol.set(r.carolId, (totalsByCarol.get(r.carolId) || 0) + 1);
    }
  }
  const seenByCarol = new Map();

  return rawSteps.map((raw, idx) => {
    let carolStepNumber = 1;
    let carolStepCount = 1;
    if (raw.carolId) {
      carolStepNumber = (seenByCarol.get(raw.carolId) || 0) + 1;
      seenByCarol.set(raw.carolId, carolStepNumber);
      carolStepCount = totalsByCarol.get(raw.carolId) || 1;
    }
    return {
      stepIndex: idx,
      pageIndex: raw.pageIndex,
      slice: raw.slice,
      carolId: raw.carolId,
      carolTitle: raw.carolTitle,
      sectionLabel: raw.sectionLabel,
      isRepeatJump: raw.isRepeatJump,
      hasInternalRepeat: raw.hasInternalRepeat,
      carolStepNumber,
      carolStepCount,
    };
  });
}
