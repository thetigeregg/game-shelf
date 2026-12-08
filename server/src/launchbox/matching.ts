import { canonicalPlatformGroupId } from '../platform-groups.js';
import {
  buildRomTitleFeatures,
  normalizeRomTitle,
  scoreRomTitleFeatures,
  type RomTitleFeatures,
} from '../roms.js';

export type LaunchboxMatchTier = 'exact' | 'romanization' | 'strong' | 'review';
export type LaunchboxMatchedVia = 'title' | 'alternateName' | 'fileName';

export interface MatchableGame {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  customTitle: string | null;
  customPlatformIgdbId: number | null;
}

export interface MatchableEntry {
  id: string;
  title: string;
  alternateNames: readonly string[];
  applicationPath: string;
  platformIgdbIds: readonly number[];
}

export interface LaunchboxMatchCandidate {
  igdbGameId: string;
  platformIgdbId: number;
  launchboxGameId: string;
  tier: LaunchboxMatchTier;
  score: number;
  matchedVia: LaunchboxMatchedVia;
  matchedName: string;
}

export interface LaunchboxMatchOptions {
  /** Pairs the user rejected, keyed with `launchboxMatchPairKey`. Never suggested again. */
  rejectedPairs?: ReadonlySet<string>;
}

export const STRONG_MATCH_THRESHOLD = 0.85;
export const REVIEW_MATCH_THRESHOLD = 0.6;
/** Fuzzy score cap when sequel numbers or ordinals disagree ("Lords of Shadow" vs "… 2"). */
const NUMBER_CLASH_SCORE_CAP = 0.3;
const MIN_PREFIX_LENGTH = 4;

const TIER_RANK: Record<LaunchboxMatchTier, number> = {
  exact: 0,
  romanization: 1,
  strong: 2,
  review: 3,
};
const VIA_RANK: Record<LaunchboxMatchedVia, number> = { title: 0, alternateName: 1, fileName: 2 };

const ROMAN_NUMERALS: Record<string, string> = {
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
  xiii: '13',
  xiv: '14',
  xv: '15',
  xvi: '16',
};
const ORDINAL_PATTERN = /\b(1st|2nd|3rd|first|second|third)\b/;
const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

interface PreparedName {
  via: LaunchboxMatchedVia;
  text: string;
  normalized: string;
  compact: string;
  numbers: string;
  ordinal: string | null;
  /** The name with a lone "x" or "v" kept as a letter ("Mega Man X" is not "Mega Man 10"). */
  literal: string;
  literalCompact: string;
  features: RomTitleFeatures;
}

interface PreparedEntry {
  id: string;
  names: PreparedName[];
}

interface Claim {
  entryId: string;
  tier: LaunchboxMatchTier;
  score: number;
  via: LaunchboxMatchedVia;
  name: string;
}

export function launchboxMatchPairKey(
  igdbGameId: string,
  platformIgdbId: number,
  launchboxGameId: string
): string {
  return `${igdbGameId}::${String(platformIgdbId)}::${launchboxGameId}`;
}

/**
 * `normalizeRomTitle` plus `&` → "and", no apostrophes, and roman numerals II–XVI as digits.
 * With `keepLoneLetters`, a standalone "x" or "v" stays a letter.
 */
export function normalizeMatchTitle(title: string, keepLoneLetters = false): string {
  const prepared = title
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/\b[ivx]+\b/gi, (numeral) => {
      const lower = numeral.toLowerCase();
      if (keepLoneLetters && (lower === 'x' || lower === 'v')) {
        return numeral;
      }
      return ROMAN_NUMERALS[lower] ?? numeral;
    });
  return normalizeRomTitle(prepared);
}

/**
 * Romanization-insensitive form for an equality check: Japanese particles (wo/o, he/e, ha/wa),
 * long vowels (ou, oo, uu), spaces and hyphens. "Seiryuu-den" = "Seiryuden".
 */
export function compactMatchTitle(normalized: string): string {
  return ` ${normalized} `
    .replace(/ wo /g, ' o ')
    .replace(/ he /g, ' e ')
    .replace(/ ha /g, ' wa ')
    .replace(/ou/g, 'o')
    .replace(/oo/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/\s+/g, '');
}

function numberSignature(normalized: string): string {
  return (normalized.match(/\b\d+\b/g) ?? [])
    .filter((value) => !/^(19|20)\d\d$/.test(value))
    .sort()
    .join(',');
}

function prepareName(via: LaunchboxMatchedVia, text: string): PreparedName | null {
  const normalized = normalizeMatchTitle(text);
  if (!normalized) {
    return null;
  }
  const literal = normalizeMatchTitle(text, true);
  return {
    via,
    text,
    normalized,
    compact: compactMatchTitle(normalized),
    numbers: numberSignature(normalized),
    ordinal: ORDINAL_PATTERN.exec(normalized)?.[1] ?? null,
    literal,
    literalCompact: compactMatchTitle(literal),
    features: buildRomTitleFeatures(normalized),
  };
}

function fileNameOf(applicationPath: string): string {
  const trimmed = applicationPath.trim();
  if (!trimmed || URI_SCHEME_PATTERN.test(trimmed)) {
    return '';
  }
  return trimmed.split(/[\\/]/).pop() ?? '';
}

function prepareEntry(entry: MatchableEntry): PreparedEntry {
  const rawNames: Array<[LaunchboxMatchedVia, string]> = [
    ['title', entry.title],
    ...entry.alternateNames.map((name): [LaunchboxMatchedVia, string] => ['alternateName', name]),
    ['fileName', fileNameOf(entry.applicationPath)],
  ];
  const seen = new Set<string>();
  const names: PreparedName[] = [];

  for (const [via, text] of rawNames) {
    const prepared = text ? prepareName(via, text) : null;
    if (prepared && !seen.has(prepared.normalized)) {
      seen.add(prepared.normalized); // keep the highest-priority source of each name
      names.push(prepared);
    }
  }

  return { id: entry.id, names };
}

function compareClaims(a: Claim, b: Claim): number {
  return (
    TIER_RANK[a.tier] - TIER_RANK[b.tier] || VIA_RANK[a.via] - VIA_RANK[b.via] || b.score - a.score
  );
}

function isWholeWordPrefix(shorter: string, longer: string): boolean {
  return shorter.length >= MIN_PREFIX_LENGTH && longer.startsWith(`${shorter} `);
}

/** Fuzzy score between two names, with the sequel-number guard and the subtitle-prefix floor. */
export function scorePreparedNames(
  game: Pick<PreparedName, 'normalized' | 'numbers' | 'ordinal' | 'features'>,
  entry: Pick<PreparedName, 'normalized' | 'numbers' | 'ordinal' | 'features'>
): number {
  const numberClash =
    game.numbers !== entry.numbers ||
    (game.ordinal !== null && entry.ordinal !== null && game.ordinal !== entry.ordinal);
  let score = scoreRomTitleFeatures(game.features, entry.features);

  if (numberClash) {
    return Math.min(score, NUMBER_CLASH_SCORE_CAP);
  }
  if (
    score < REVIEW_MATCH_THRESHOLD &&
    (isWholeWordPrefix(game.normalized, entry.normalized) ||
      isWholeWordPrefix(entry.normalized, game.normalized))
  ) {
    score = REVIEW_MATCH_THRESHOLD;
  }
  return score;
}

class LaunchboxEntryIndex {
  private readonly entriesByGroup = new Map<number, PreparedEntry[]>();
  private readonly exact = new Map<string, Array<{ entry: PreparedEntry; name: PreparedName }>>();
  private readonly compact = new Map<string, Array<{ entry: PreparedEntry; name: PreparedName }>>();

  constructor(entries: readonly MatchableEntry[]) {
    for (const raw of entries) {
      const entry = prepareEntry(raw);
      const groups = new Set(raw.platformIgdbIds.map(canonicalPlatformGroupId));
      for (const group of groups) {
        const list = this.entriesByGroup.get(group) ?? [];
        list.push(entry);
        this.entriesByGroup.set(group, list);
        for (const name of entry.names) {
          pushToMap(this.exact, `${String(group)}|${name.normalized}`, { entry, name });
          pushToMap(this.compact, `${String(group)}|${name.compact}`, { entry, name });
        }
      }
    }
  }

  entriesIn(group: number): readonly PreparedEntry[] {
    return this.entriesByGroup.get(group) ?? [];
  }

  exactMatches(group: number, name: PreparedName) {
    return this.exact.get(`${String(group)}|${name.normalized}`) ?? [];
  }

  compactMatches(group: number, name: PreparedName) {
    return this.compact.get(`${String(group)}|${name.compact}`) ?? [];
  }
}

function pushToMap<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

function keepBetterClaim(claims: Map<string, Claim>, claim: Claim): void {
  const existing = claims.get(claim.entryId);
  if (!existing || compareClaims(claim, existing) < 0) {
    claims.set(claim.entryId, claim);
  }
}

function findClaims(
  game: MatchableGame,
  index: LaunchboxEntryIndex,
  rejectedPairs: ReadonlySet<string>
): Claim[] {
  const groups = new Set(
    [game.platformIgdbId, game.customPlatformIgdbId]
      .filter((id): id is number => typeof id === 'number' && id > 0)
      .map(canonicalPlatformGroupId)
  );
  const gameNames = [game.title, game.customTitle]
    .map((text) => (text ? prepareName('title', text) : null))
    .filter((name): name is PreparedName => name !== null);
  const isRejected = (entryId: string) =>
    rejectedPairs.has(launchboxMatchPairKey(game.igdbGameId, game.platformIgdbId, entryId));

  const claims = new Map<string, Claim>();
  for (const group of groups) {
    for (const gameName of gameNames) {
      for (const { entry, name } of index.exactMatches(group, gameName)) {
        if (!isRejected(entry.id)) {
          const literalClash = gameName.literal !== name.literal;
          keepBetterClaim(claims, {
            entryId: entry.id,
            tier: literalClash ? 'review' : 'exact',
            score: literalClash ? REVIEW_MATCH_THRESHOLD : 1,
            via: name.via,
            name: name.text,
          });
        }
      }
      for (const { entry, name } of index.compactMatches(group, gameName)) {
        if (!isRejected(entry.id)) {
          const literalClash = gameName.literalCompact !== name.literalCompact;
          keepBetterClaim(claims, {
            entryId: entry.id,
            tier: literalClash ? 'review' : 'romanization',
            score: literalClash ? REVIEW_MATCH_THRESHOLD : 1,
            via: name.via,
            name: name.text,
          });
        }
      }
    }
  }
  if (claims.size > 0) {
    return [...claims.values()];
  }

  // No exact match: suggest the single best fuzzy candidate.
  let best: Claim | null = null;
  for (const group of groups) {
    for (const entry of index.entriesIn(group)) {
      if (isRejected(entry.id)) {
        continue;
      }
      for (const name of entry.names) {
        for (const gameName of gameNames) {
          const score = scorePreparedNames(gameName, name);
          if (score < REVIEW_MATCH_THRESHOLD) {
            continue;
          }
          const claim: Claim = {
            entryId: entry.id,
            tier: score >= STRONG_MATCH_THRESHOLD ? 'strong' : 'review',
            score,
            via: name.via,
            name: name.text,
          };
          if (!best || compareClaims(claim, best) < 0) {
            best = claim;
          }
        }
      }
    }
  }
  return best ? [best] : [];
}

/**
 * Matches Collection games to LaunchBox entries within the same platform group.
 *
 * Exact and romanization matches return every matching entry (duplicates, regional copies).
 * Otherwise the best fuzzy candidate is returned as `strong` or `review`. When several games
 * claim one entry automatically, only the best claim keeps its tier and the others drop to
 * `review`. Equal claims all keep their tier.
 */
export function matchLaunchboxEntries(
  games: readonly MatchableGame[],
  entries: readonly MatchableEntry[],
  options: LaunchboxMatchOptions = {}
): LaunchboxMatchCandidate[] {
  const index = new LaunchboxEntryIndex(entries);
  const rejectedPairs = options.rejectedPairs ?? new Set<string>();
  const results: Array<{ game: MatchableGame; claim: Claim }> = [];

  for (const game of games) {
    for (const claim of findClaims(game, index, rejectedPairs)) {
      results.push({ game, claim });
    }
  }

  const bestAutoClaimByEntry = new Map<string, Claim>();
  for (const { claim } of results) {
    if (claim.tier !== 'review') {
      keepBetterClaim(bestAutoClaimByEntry, claim);
    }
  }

  return results.map(({ game, claim }) => {
    const best = bestAutoClaimByEntry.get(claim.entryId);
    const demote = claim.tier !== 'review' && best && compareClaims(claim, best) > 0;
    return {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      launchboxGameId: claim.entryId,
      tier: demote ? 'review' : claim.tier,
      score: Number(claim.score.toFixed(4)),
      matchedVia: claim.via,
      matchedName: claim.name,
    };
  });
}
