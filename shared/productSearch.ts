export interface SearchableProductIdentity {
  name: string;
  shortName?: string | null;
  category?: string | null;
  subcategory?: string | null;
  availableSizes?: readonly string[];
  packSize?: string | null;
}

export interface ProductSearchMatch<T> {
  item: T;
  score: number;
  usedFuzzy: boolean;
}

export interface ProductSearchOutcome<T> {
  matches: ProductSearchMatch<T>[];
  hasFuzzyOnlyResults: boolean;
}

function normalizeAsciiLower(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function tokenizeSearchText(raw: string): string[] {
  const normalized = normalizeAsciiLower(raw);
  return normalized
    .split(/[^a-z0-9]+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function collapseSearchText(raw: string): string {
  return normalizeAsciiLower(raw).replace(/[^a-z0-9]+/g, '');
}

/**
 * Computes Optimal String Alignment (restricted Damerau-Levenshtein) distance.
 * Adjacent transpositions (e.g. "makahna" <-> "makhana") count as 1 edit.
 */
export function damerauLevenshteinDistance(
  a: string,
  b: string,
  maxDistance = 3
): number {
  const m = a.length;
  const n = b.length;
  if (a === b) return 0;
  if (Math.abs(m - n) > maxDistance) return maxDistance + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0)
  );

  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );

      if (
        i > 1 &&
        j > 1 &&
        ai === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === bj
      ) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }

      dp[i][j] = val;
    }
  }

  return dp[m][n];
}

interface TokenMatchEvaluation {
  score: number;
  usedFuzzy: boolean;
}

function evaluateTokenAgainstField(
  qTok: string,
  fieldText: string,
  fieldWeight: number
): TokenMatchEvaluation | null {
  const words = tokenizeSearchText(fieldText);
  if (words.length === 0) return null;

  let bestDirectScore = -1;
  let bestFuzzyScore = -1;

  for (let wordIdx = 0; wordIdx < words.length; wordIdx += 1) {
    const word = words[wordIdx];
    const leadBoost = wordIdx === 0 ? 1.04 : 1;

    if (word === qTok) {
      const s = fieldWeight * 1.0 * leadBoost;
      if (s > bestDirectScore) bestDirectScore = s;
      continue;
    }

    if (word.startsWith(qTok)) {
      const coverage = qTok.length / word.length;
      const s = fieldWeight * (0.86 + 0.1 * coverage) * leadBoost;
      if (s > bestDirectScore) bestDirectScore = s;
      continue;
    }

    if (qTok.length >= 3 && word.includes(qTok)) {
      const s = fieldWeight * 0.76 * leadBoost;
      if (s > bestDirectScore) bestDirectScore = s;
      continue;
    }

    // Typo-tolerant fuzzy matching only starts at >= 4 chars so short prefixes never over-match
    if (qTok.length >= 4 && word.length >= 3) {
      const maxLen = Math.max(qTok.length, word.length);
      const maxEdits = qTok.length >= 5 && maxLen >= 7 ? 2 : 1;
      const fullDist = damerauLevenshteinDistance(qTok, word, maxEdits);
      if (fullDist <= maxEdits) {
        const penalty = fullDist === 1 ? 0.56 : 0.42;
        const s = fieldWeight * penalty * leadBoost;
        if (s > bestFuzzyScore) bestFuzzyScore = s;
        continue;
      }

      // Prefix-fuzzy handles mid-typing with typos (e.g. "makhn" -> "makhan" in "makhana")
      if (word.length > qTok.length + 1) {
        const sameLenDist = damerauLevenshteinDistance(
          qTok,
          word.slice(0, qTok.length),
          1
        );
        const plusOneDist = damerauLevenshteinDistance(
          qTok,
          word.slice(0, qTok.length + 1),
          1
        );
        if (sameLenDist <= 1 || plusOneDist <= 1) {
          const s = fieldWeight * 0.52 * leadBoost;
          if (s > bestFuzzyScore) bestFuzzyScore = s;
        }
      }
    }
  }

  // Collapsed compound fallback (e.g. "periperi" vs "Peri-Peri")
  if (bestDirectScore < 0 && qTok.length >= 5) {
    const collapsedField = collapseSearchText(fieldText);
    if (collapsedField.includes(qTok)) {
      bestDirectScore = fieldWeight * 0.78;
    } else if (bestFuzzyScore < 0 && words.length <= 2) {
      const collapsedDist = damerauLevenshteinDistance(qTok, collapsedField, 1);
      if (collapsedDist <= 1) {
        bestFuzzyScore = fieldWeight * 0.48;
      }
    }
  }

  if (bestDirectScore >= 0) {
    return { score: bestDirectScore, usedFuzzy: false };
  }
  if (bestFuzzyScore >= 0) {
    return { score: bestFuzzyScore, usedFuzzy: true };
  }
  return null;
}

function evaluatePackSizeToken(
  qTok: string,
  packSizes: readonly string[]
): TokenMatchEvaluation | null {
  if (!/^\d/.test(qTok) || packSizes.length === 0) return null;
  for (const size of packSizes) {
    const normalized = collapseSearchText(size);
    if (!normalized) continue;
    if (normalized === qTok) {
      return { score: 58, usedFuzzy: false };
    }
    if (normalized.startsWith(qTok)) {
      return { score: 50, usedFuzzy: false };
    }
  }
  return null;
}

export function matchProductIdentity<T extends SearchableProductIdentity>(
  item: T,
  rawQuery: string
): ProductSearchMatch<T> | null {
  const qTokens = tokenizeSearchText(rawQuery);
  if (qTokens.length === 0) {
    return { item, score: 0, usedFuzzy: false };
  }

  const fields: Array<{ text: string; weight: number }> = [
    { text: item.name ?? '', weight: 100 },
    { text: item.shortName ?? '', weight: 86 },
    { text: item.category ?? '', weight: 72 },
    { text: item.subcategory ?? '', weight: 66 },
  ];

  const packSizes = [
    ...(item.availableSizes ?? []),
    ...(item.packSize ? [item.packSize] : []),
  ];

  let totalScore = 0;
  let usedFuzzy = false;
  let matchedTokenCount = 0;

  for (const qTok of qTokens) {
    let bestForToken: TokenMatchEvaluation | null = null;

    for (const field of fields) {
      if (!field.text) continue;
      const evalResult = evaluateTokenAgainstField(qTok, field.text, field.weight);
      if (!evalResult) continue;
      if (
        !bestForToken ||
        (!evalResult.usedFuzzy && bestForToken.usedFuzzy) ||
        (evalResult.usedFuzzy === bestForToken.usedFuzzy &&
          evalResult.score > bestForToken.score)
      ) {
        bestForToken = evalResult;
      }
    }

    const packEval = evaluatePackSizeToken(qTok, packSizes);
    if (packEval && (!bestForToken || packEval.score > bestForToken.score)) {
      bestForToken = packEval;
    }

    if (bestForToken) {
      matchedTokenCount += 1;
      totalScore += bestForToken.score;
      if (bestForToken.usedFuzzy) usedFuzzy = true;
    }
  }

  if (matchedTokenCount < qTokens.length) {
    // Allow multi-word spaced input to match a compound single word or adjacent pair (e.g. "pop corn" -> "popcorn", "pop crn" -> "popcorn")
    const collapsedQuery = qTokens.join('');
    if (qTokens.length >= 2 && collapsedQuery.length >= 5) {
      let bestCompound: TokenMatchEvaluation | null = null;
      for (const field of fields) {
        if (!field.text) continue;
        const evalCompound = evaluateTokenAgainstField(
          collapsedQuery,
          field.text,
          field.weight
        );
        if (!evalCompound) continue;
        if (
          !bestCompound ||
          (!evalCompound.usedFuzzy && bestCompound.usedFuzzy) ||
          (evalCompound.usedFuzzy === bestCompound.usedFuzzy &&
            evalCompound.score > bestCompound.score)
        ) {
          bestCompound = evalCompound;
        }
      }
      if (!bestCompound) return null;
      totalScore = bestCompound.score;
      usedFuzzy = bestCompound.usedFuzzy;
    } else {
      return null;
    }
  }

  // Exact full phrase boost in name / shortName / category
  const collapsedQ = collapseSearchText(rawQuery);
  const collapsedName = collapseSearchText(item.name ?? '');
  const collapsedShort = collapseSearchText(item.shortName ?? '');
  const collapsedCat = collapseSearchText(item.category ?? '');
  if (collapsedName === collapsedQ) {
    totalScore += 55;
  } else if (collapsedName.startsWith(collapsedQ)) {
    totalScore += 32;
  } else if (collapsedName.includes(collapsedQ)) {
    totalScore += 18;
  } else if (collapsedShort === collapsedQ) {
    totalScore += 40;
  } else if (collapsedCat === collapsedQ) {
    totalScore += 16;
  }

  return {
    item,
    score: totalScore,
    usedFuzzy,
  };
}

export function searchProductsByIdentity<T extends SearchableProductIdentity>(
  items: readonly T[],
  rawQuery: string
): ProductSearchOutcome<T> {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return {
      matches: items.map((item) => ({ item, score: 0, usedFuzzy: false })),
      hasFuzzyOnlyResults: false,
    };
  }

  const matched: ProductSearchMatch<T>[] = [];
  for (const item of items) {
    const result = matchProductIdentity(item, trimmed);
    if (result) {
      matched.push(result);
    }
  }

  matched.sort((a, b) => {
    if (a.usedFuzzy !== b.usedFuzzy) {
      return a.usedFuzzy ? 1 : -1;
    }
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.item.name.localeCompare(b.item.name);
  });

  const hasExactMatch = matched.some((m) => !m.usedFuzzy);
  return {
    matches: matched,
    hasFuzzyOnlyResults: matched.length > 0 && !hasExactMatch,
  };
}
