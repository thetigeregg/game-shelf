import type { QueryResult, QueryResultRow } from 'pg';

export type PopularityFeed = 'trending' | 'upcoming' | 'recent';

interface Queryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<T>>;
}

/** IGDB popularity_types ids, verified against the live API. */
export const POPULARITY_TYPE = {
  visits: 1,
  wantToPlay: 2,
  playing: 3,
  steamPeakPlayers: 5,
  steamTopSellers: 9,
  steamMostWishlisted: 10,
  twitchHoursWatched: 34,
} as const;

/** Not an IGDB popularity type: hypes come from the game itself. */
export const HYPES_SIGNAL = 0;

/**
 * The signals each feed is scored on. They aren't weighted: IGDB's data has too
 * many holes (no Twitch hours for most of the biggest games, no Steam players
 * for console-only ones) to treat a missing signal as a lack of interest.
 */
export const POPULARITY_FEED_SIGNALS: Readonly<Record<PopularityFeed, readonly number[]>> = {
  trending: [
    POPULARITY_TYPE.steamPeakPlayers,
    POPULARITY_TYPE.playing,
    POPULARITY_TYPE.visits,
    POPULARITY_TYPE.twitchHoursWatched,
  ],
  upcoming: [POPULARITY_TYPE.steamMostWishlisted, POPULARITY_TYPE.wantToPlay, HYPES_SIGNAL],
  recent: [
    POPULARITY_TYPE.steamPeakPlayers,
    POPULARITY_TYPE.steamTopSellers,
    POPULARITY_TYPE.visits,
    POPULARITY_TYPE.playing,
    POPULARITY_TYPE.twitchHoursWatched,
  ],
};

/** IGDB's values for these only encode a position, so gaps between them mean nothing. */
const RANK_ONLY_SIGNALS: readonly number[] = [
  POPULARITY_TYPE.steamTopSellers,
  POPULARITY_TYPE.steamMostWishlisted,
];

/**
 * A score averages a game's strongest signals. Two, so that a game can't reach
 * the top on one list alone, yet isn't marked down for lists it can't be on.
 */
const SIGNALS_PER_SCORE = 2;

/** The fetch takes at most 500 games per type; rank 501 is worth nothing. */
const RANK_FLOOR = 501;

/**
 * A type IGDB has stopped recalculating is ignored after this long. IGDB can
 * leave a type unchanged for about a week, so this is well above its daily goal.
 */
const MAX_SIGNAL_AGE_DAYS = 14;

const NUMERIC_PATTERN = '^[0-9]+(\\.[0-9]+)?$';

/**
 * Rebuilds every feed's scores (0-100) from the latest fetch of each popularity
 * type.
 *
 * Raw values can't be compared across types, so each is turned into a 0-1
 * strength within its type: half its log-scaled rank, half how close its value
 * is to the type's highest, so a runaway leader stays ahead. Games that have
 * dropped out of every list lose their score.
 */
export async function rebuildFeedScores(queryable: Queryable, now: Date): Promise<number> {
  const feedSignals = Object.entries(POPULARITY_FEED_SIGNALS).flatMap(([feed, signals]) =>
    signals.map((signal) => ({ feed, signal }))
  );

  const result = await queryable.query(
    `
    WITH feed_signals AS (
      SELECT f.feed, f.signal
      FROM UNNEST($1::text[], $2::integer[]) AS f(feed, signal)
    ),
    latest_fetch AS (
      SELECT popularity_type, MAX(fetched_at) AS fetched_at
      FROM game_popularity
      GROUP BY popularity_type
    ),
    current_signals AS (
      SELECT gp.game_id, gp.popularity_type, gp.value
      FROM game_popularity AS gp
      INNER JOIN latest_fetch AS lf
        ON lf.popularity_type = gp.popularity_type
       AND lf.fetched_at = gp.fetched_at
      WHERE COALESCE(gp.calculated_at, gp.fetched_at)
        > $4::timestamptz - make_interval(days => $5::integer)
    ),
    unreleased_hypes AS (
      SELECT
        g.igdb_game_id AS game_id,
        MAX(
          CASE
            WHEN BTRIM(COALESCE(g.payload->>'hypes', '')) ~ '${NUMERIC_PATTERN}'
            THEN BTRIM(g.payload->>'hypes')::double precision
          END
        ) AS value
      FROM games AS g
      WHERE g.igdb_game_id IN (SELECT game_id FROM current_signals)
        AND CASE
          WHEN BTRIM(COALESCE(g.payload->>'first_release_date', '')) ~ '^[0-9]+$'
          THEN BTRIM(g.payload->>'first_release_date')::bigint
            > EXTRACT(EPOCH FROM $4::timestamptz)
          ELSE TRUE
        END
      GROUP BY g.igdb_game_id
    ),
    signals AS (
      SELECT game_id, popularity_type AS signal, value FROM current_signals WHERE value > 0
      UNION ALL
      SELECT game_id, ${String(HYPES_SIGNAL)}, value FROM unreleased_hypes WHERE value > 0
    ),
    ranked AS (
      SELECT
        game_id,
        signal,
        LN(value) AS log_value,
        LN(MIN(value) OVER (PARTITION BY signal)) AS log_lowest,
        LN(MAX(value) OVER (PARTITION BY signal)) AS log_highest,
        GREATEST(
          0,
          1 - LN((RANK() OVER (PARTITION BY signal ORDER BY value DESC))::double precision)
            / LN(${String(RANK_FLOOR)}::double precision)
        ) AS rank_strength
      FROM signals
    ),
    strengths AS (
      SELECT
        game_id,
        signal,
        CASE
          WHEN signal = ANY($3::integer[]) OR log_highest = log_lowest THEN rank_strength
          ELSE (rank_strength + (log_value - log_lowest) / (log_highest - log_lowest)) / 2
        END AS strength
      FROM ranked
    ),
    strongest_first AS (
      SELECT
        f.feed,
        s.game_id,
        s.strength,
        ROW_NUMBER() OVER (PARTITION BY f.feed, s.game_id ORDER BY s.strength DESC) AS position
      FROM strengths AS s
      INNER JOIN feed_signals AS f ON f.signal = s.signal
    ),
    scored AS (
      SELECT
        feed,
        game_id,
        100 * SUM(strength) FILTER (WHERE position <= ${String(SIGNALS_PER_SCORE)})
          / ${String(SIGNALS_PER_SCORE)} AS score,
        COUNT(*)::integer AS signal_count
      FROM strongest_first
      GROUP BY feed, game_id
    ),
    -- A feed with no usable signals keeps its last scores rather than emptying.
    removed AS (
      DELETE FROM game_popularity_feed_scores AS fs
      WHERE fs.feed IN (SELECT feed FROM scored WHERE score > 0)
        AND NOT EXISTS (
          SELECT 1
          FROM scored AS s
          WHERE s.feed = fs.feed AND s.game_id = fs.game_id AND s.score > 0
        )
    )
    INSERT INTO game_popularity_feed_scores AS fs (feed, game_id, score, signal_count, computed_at)
    SELECT feed, game_id, score, signal_count, $4::timestamptz
    FROM scored
    WHERE score > 0
    ON CONFLICT (feed, game_id)
    DO UPDATE
      SET score = EXCLUDED.score,
          signal_count = EXCLUDED.signal_count,
          computed_at = EXCLUDED.computed_at
    `,
    [
      feedSignals.map((entry) => entry.feed),
      feedSignals.map((entry) => entry.signal),
      RANK_ONLY_SIGNALS,
      now.toISOString(),
      MAX_SIGNAL_AGE_DAYS,
    ]
  );

  return result.rowCount ?? 0;
}
