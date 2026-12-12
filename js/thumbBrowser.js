/**
 * Pure navigation helpers for quickly thumbing through carols:
 * - Smart A–Z indexing (ignoring leading articles "The ", "An ", "A " to match the songbook TOC)
 * - Repeated-tap letter cycling across carols sharing an initial
 * - Carol-to-carol Prev/Next jumping that skips interior pages of multi-page songs
 */

const LEADING_ARTICLES = ['the ', 'an ', 'a '];

/**
 * Returns the alphabetical index letter for a carol title, ignoring leading articles
 * ("The ", "An ", "A ") to match the Café Carolers songbook ordering.
 */
export function indexLetter(title) {
  const trimmed = String(title || '').trim();
  if (!trimmed) return '#';
  const lower = trimmed.toLowerCase();
  let stripped = trimmed;
  for (const prefix of LEADING_ARTICLES) {
    if (lower.startsWith(prefix) && trimmed.length > prefix.length) {
      stripped = trimmed.slice(prefix.length).trimStart();
      break;
    }
  }
  const match = stripped.match(/[A-Za-z]/);
  return match ? match[0].toUpperCase() : '#';
}

/**
 * Distinct alphabetical letters present in `carols`, sorted A–Z with '#' last if present.
 */
export function availableLetters(carols) {
  const set = new Set();
  for (const carol of carols || []) {
    set.add(indexLetter(carol.title));
  }
  return Array.from(set).sort((a, b) => {
    if (a === '#') return 1;
    if (b === '#') return -1;
    return a.localeCompare(b);
  });
}

/**
 * All carols matching `letter` in songbook order.
 */
export function carolsForLetter(carols, letter) {
  const target = String(letter || '').toUpperCase();
  return (carols || []).filter((c) => indexLetter(c.title) === target);
}

/**
 * Jumps to the first carol under `letter`, or cycles to the next carol under `letter`
 * if `currentCarolId` already belongs to that letter group.
 */
export function nextCarolForLetter(carols, currentCarolId, letter) {
  const matches = carolsForLetter(carols, letter);
  if (!matches.length) return null;
  const currentIdx = matches.findIndex((c) => c.id === currentCarolId);
  if (currentIdx >= 0) {
    return matches[(currentIdx + 1) % matches.length];
  }
  return matches[0];
}

/**
 * Returns the 1-based position and total count of `carol` within its letter group, or null.
 */
export function letterGroupPosition(carols, carol) {
  if (!carol) return null;
  const matches = carolsForLetter(carols, indexLetter(carol.title));
  const idx = matches.findIndex((c) => c.id === carol.id);
  return idx >= 0 ? { position: idx + 1, total: matches.length } : null;
}

/**
 * Returns the adjacent carol in songbook order relative to `currentPageIndex`.
 * Skips interior pages of multi-page carols and handles Cover/TOC/Back-Cover pages cleanly.
 */
export function adjacentCarol(carols, currentPageIndex, delta) {
  if (!carols || !carols.length || !delta) return null;
  const exactIndex = carols.findIndex(
    (c) => currentPageIndex >= c.startPageIndex && currentPageIndex <= c.endPageIndex
  );
  if (exactIndex >= 0) {
    const nextIdx = exactIndex + delta;
    return nextIdx >= 0 && nextIdx < carols.length ? carols[nextIdx] : null;
  }
  if (delta > 0) {
    const nextIdx = carols.findIndex((c) => c.startPageIndex > currentPageIndex);
    if (nextIdx < 0) return null;
    const targetIdx = nextIdx + delta - 1;
    return targetIdx >= 0 && targetIdx < carols.length ? carols[targetIdx] : null;
  }
  let prevIdx = -1;
  for (let i = carols.length - 1; i >= 0; i--) {
    if (carols[i].endPageIndex < currentPageIndex) {
      prevIdx = i;
      break;
    }
  }
  if (prevIdx < 0) return null;
  const targetIdx = prevIdx + delta + 1;
  return targetIdx >= 0 && targetIdx < carols.length ? carols[targetIdx] : null;
}

/**
 * Maps `currentPageIndex` to a clamped index in `carols` for the continuous thumb scrubber.
 */
export function scrubberIndexForPage(carols, currentPageIndex) {
  if (!carols || !carols.length) return 0;
  const exactIndex = carols.findIndex(
    (c) => currentPageIndex >= c.startPageIndex && currentPageIndex <= c.endPageIndex
  );
  if (exactIndex >= 0) return exactIndex;
  if (currentPageIndex < carols[0].startPageIndex) return 0;
  if (currentPageIndex > carols[carols.length - 1].endPageIndex) return carols.length - 1;
  for (let i = carols.length - 1; i >= 0; i--) {
    if (carols[i].startPageIndex <= currentPageIndex) return i;
  }
  return 0;
}

/**
 * Relative URL for a bundled carol's first-page sheet preview image.
 */
export function carolThumbnailUrl(carol) {
  const num = String((carol?.startPageIndex ?? 0) + 1).padStart(2, '0');
  return `assets/pages/page-${num}.png`;
}
