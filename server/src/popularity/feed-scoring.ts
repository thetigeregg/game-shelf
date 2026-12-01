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
 * How much each signal counts towards a feed. Each feed's weights add up to 1,
 * so a game that tops every list scores 100. Twitch is weighted low because
 * IGDB reports zero hours for some of Twitch's biggest games.
 */
export const POPULARITY_FEED_WEIGHTS: Readonly<
  Record<PopularityFeed, ReadonlyArray<{ signal: number; weight: number }>>
> = {
  trending: [
    { signal: POPULARITY_TYPE.steamPeakPlayers, weight: 0.3 },
    { signal: POPULARITY_TYPE.playing, weight: 0.3 },
    { signal: POPULARITY_TYPE.visits, weight: 0.25 },
    { signal: POPULARITY_TYPE.twitchHoursWatched, weight: 0.15 },
  ],
  upcoming: [
    { signal: POPULARITY_TYPE.steamMostWishlisted, weight: 0.4 },
    { signal: POPULARITY_TYPE.wantToPlay, weight: 0.3 },
    { signal: HYPES_SIGNAL, weight: 0.3 },
  ],
  recent: [
    { signal: POPULARITY_TYPE.steamPeakPlayers, weight: 0.25 },
    { signal: POPULARITY_TYPE.steamTopSellers, weight: 0.25 },
    { signal: POPULARITY_TYPE.visits, weight: 0.2 },
    { signal: POPULARITY_TYPE.playing, weight: 0.15 },
    { signal: POPULARITY_TYPE.twitchHoursWatched, weight: 0.15 },
  ],
};

/** The fetch takes at most 500 games per type; rank 501 is worth nothing. */
const RANK_FLOOR = 501;

/**
 * A type IGDB has stopped recalculating is ignored after this long. IGDB can
 * leave a type unchanged for about a week, so this is well above its daily goal.
 */
const MAX_SIGNAL_AGE_DAYS = 14;

const NUMERIC_PATTERN = '^[0-9]+(\\.[0-9]+)?$';

/**
 * Rebuilds every feed's scores from the latest fetch of each popularity type.
 *
 * Raw values can't be compared across types, so games are ranked within each
 * type and the ranks combined. Ranks are log-scaled, so the top of each list
 * counts far more than its tail. Games that have dropped out of every list lose
 * their score.
 */
export async function rebuildFeedScores(queryable: Queryable, now: Date): Promise<number> {
  const weights = Object.entries(POPULARITY_FEED_WEIGHTS).flatMap(([feed, entries]) =>
    entries.map((entry) => ({ feed, ...entry }))
  );

  const result = await queryable.query(
    `
    WITH weights AS (
      SELECT w.feed, w.signal, w.weight
      FROM UNNEST($1::text[], $2::integer[], $3::double precision[]) AS w(feed, signal, weight)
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
        RANK() OVER (PARTITION BY signal ORDER BY value DESC)::double precision AS signal_rank
      FROM signals
    ),
    scored AS (
      SELECT
        w.feed,
        r.game_id,
        100 * SUM(
          w.weight * GREATEST(0, 1 - LN(r.signal_rank) / LN(${String(RANK_FLOOR)}::double precision))
        ) AS score
      FROM ranked AS r
      INNER JOIN weights AS w ON w.signal = r.signal
      GROUP BY w.feed, r.game_id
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
    INSERT INTO game_popularity_feed_scores AS fs (feed, game_id, score, computed_at)
    SELECT feed, game_id, score, $4::timestamptz
    FROM scored
    WHERE score > 0
    ON CONFLICT (feed, game_id)
    DO UPDATE SET score = EXCLUDED.score, computed_at = EXCLUDED.computed_at
    `,
    [
      weights.map((entry) => entry.feed),
      weights.map((entry) => entry.signal),
      weights.map((entry) => entry.weight),
      now.toISOString(),
      MAX_SIGNAL_AGE_DAYS,
    ]
  );

  return result.rowCount ?? 0;
}
