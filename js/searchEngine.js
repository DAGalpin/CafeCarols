/**
 * Weighted client-side songbook search engine matching the Android app's ranking:
 * song number > PDF page > title > aliases > key > credit > lyrics snippet > subsequence.
 */

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9#♯b♭\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSubsequence(needle, haystack) {
  if (!needle) return true;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) ni++;
  }
  return ni === needle.length;
}

function extractLyricSnippet(fullText, rawQuery) {
  if (!fullText) return null;
  const lower = fullText.toLowerCase();
  const qLower = rawQuery.trim().toLowerCase();
  let idx = lower.indexOf(qLower);
  if (idx < 0) {
    const firstTok = qLower.split(/\s+/).find((t) => t.length >= 2);
    if (firstTok) idx = lower.indexOf(firstTok);
  }
  if (idx < 0) return null;
  const start = Math.max(0, idx - 24);
  const end = Math.min(fullText.length, idx + Math.max(qLower.length, 24) + 32);
  let snippet = fullText.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) snippet = '…' + snippet;
  if (end < fullText.length) snippet = snippet + '…';
  return snippet;
}

function scoreCarol(carol, rawQuery, normalizedQuery, numericQuery, queryTokens) {
  // 1. Direct song number or 1-based PDF page number match
  if (numericQuery !== null) {
    const pdfPageOneBased = carol.startPageIndex + 1;
    if (carol.songNumber === numericQuery) {
      return {
        carol,
        score: 1050,
        matchBadge: 'Song #',
        matchedSnippet: `Song #${carol.songNumber} • PDF p.${pdfPageOneBased}`,
      };
    }
    if (pdfPageOneBased === numericQuery) {
      return {
        carol,
        score: 980,
        matchBadge: 'Page',
        matchedSnippet: `PDF p.${pdfPageOneBased} • Song #${carol.songNumber}`,
      };
    }
  }

  const normTitle = normalize(carol.title);

  // 2. Exact / prefix / substring title match
  if (normTitle === normalizedQuery) return { carol, score: 950, matchBadge: 'Title', matchedSnippet: null };
  if (normTitle.startsWith(normalizedQuery)) return { carol, score: 900, matchBadge: 'Title', matchedSnippet: null };
  if (normTitle.includes(normalizedQuery)) return { carol, score: 820, matchBadge: 'Title', matchedSnippet: null };

  // 3. Alias / alternate title match
  for (const alias of carol.aliases || []) {
    const normAlias = normalize(alias);
    if (normAlias.startsWith(normalizedQuery)) {
      return { carol, score: 780, matchBadge: 'Also known as', matchedSnippet: alias };
    }
    if (normAlias.includes(normalizedQuery)) {
      return { carol, score: 730, matchBadge: 'Also known as', matchedSnippet: alias };
    }
  }

  // 4. Musical key search (e.g., "G minor", "Bb major", "Eb")
  const key = carol.detectedKey?.key;
  if (key) {
    const keyNameNorm = normalize(key.displayName);
    const keyAsciiNorm = normalize(key.asciiName);
    const keyShortNorm = normalize(key.shortName);
    if (
      keyNameNorm.includes(normalizedQuery) ||
      keyAsciiNorm.includes(normalizedQuery) ||
      keyShortNorm === normalizedQuery
    ) {
      return { carol, score: 680, matchBadge: 'Key', matchedSnippet: key.displayName };
    }
  }

  // 5. Composer / arranger credit match
  const normCredit = normalize(carol.credit);
  if (normCredit && normCredit.includes(normalizedQuery)) {
    return { carol, score: 640, matchBadge: 'Credit', matchedSnippet: carol.credit };
  }

  // 6. All tokens match across title + aliases + credit
  const combinedHeader = `${normTitle} ${(carol.aliases || []).map(normalize).join(' ')} ${normCredit}`;
  if (queryTokens.length > 1 && queryTokens.every((tok) => combinedHeader.includes(tok))) {
    return { carol, score: 610, matchBadge: 'Title', matchedSnippet: null };
  }

  // 7. Full-text lyrics / page text match
  const normLyrics = normalize(carol.searchText);
  if (normLyrics) {
    if (
      normLyrics.includes(normalizedQuery) ||
      (queryTokens.length > 0 && queryTokens.every((tok) => normLyrics.includes(tok)))
    ) {
      return {
        carol,
        score: 500,
        matchBadge: 'Lyrics',
        matchedSnippet: extractLyricSnippet(carol.searchText, rawQuery),
      };
    }
  }

  // 8. Typo-tolerant subsequence fallback on title
  const compactQ = normalizedQuery.replace(/\s+/g, '');
  if (compactQ.length >= 3 && isSubsequence(compactQ, normTitle.replace(/\s+/g, ''))) {
    return { carol, score: 380, matchBadge: 'Title', matchedSnippet: null };
  }

  return null;
}

export function searchCarols(carols, rawQuery = '', keyFilterSemitone = null) {
  const filtered =
    keyFilterSemitone !== null && keyFilterSemitone !== undefined
      ? carols.filter((c) => c.detectedKey?.key?.tonic?.semitone === keyFilterSemitone)
      : carols;

  const query = String(rawQuery || '').trim();
  if (!query) {
    return filtered.map((carol) => ({
      carol,
      score: 0,
      matchBadge: null,
      matchedSnippet: null,
    }));
  }

  const normalizedQuery = normalize(query);
  const numCandidate = query.replace(/^(p\.|p|#)/i, '').trim();
  const numericQuery = /^\d+$/.test(numCandidate) ? parseInt(numCandidate, 10) : null;
  const queryTokens = normalizedQuery.split(' ').filter(Boolean);

  return filtered
    .map((carol) => scoreCarol(carol, query, normalizedQuery, numericQuery, queryTokens))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.carol.songNumber - b.carol.songNumber);
}
