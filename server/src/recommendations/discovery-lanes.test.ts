import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDiscoveryRecommendationLanes } from './discovery-lanes.js';
import { DiscoverySource, RankedRecommendationItem } from './types.js';

const SOURCES: Record<string, DiscoverySource> = { p: 'popular', r: 'recent', s: 'similar' };

/** Ids start with their source: p1 is popular, r1 recent, s1 similar. */
function items(prefix: string, count: number, score: number): RankedRecommendationItem[] {
  return Array.from({ length: count }, (_, index) => ({
    igdbGameId: `${prefix}${String(index + 1)}`,
    platformIgdbId: 6,
    scoreTotal: score - index / 1000,
  })) as RankedRecommendationItem[];
}

function build(params: {
  items: RankedRecommendationItem[];
  popular?: RankedRecommendationItem[];
  recent?: RankedRecommendationItem[];
  laneLimit: number;
  series?: Record<string, string[]>;
}) {
  const lanes = buildDiscoveryRecommendationLanes({
    items: params.items,
    popularItems: params.popular ?? [],
    recentItems: params.recent ?? [],
    laneLimit: params.laneLimit,
    sourceOf: (item) => SOURCES[item.igdbGameId[0]],
    seriesOf: (item) => params.series?.[item.igdbGameId] ?? [],
  });
  const ids = (lane: RankedRecommendationItem[]): string[] => lane.map((item) => item.igdbGameId);
  return {
    lanes,
    blended: ids(lanes.blended),
    popular: ids(lanes.popular),
    recent: ids(lanes.recent),
  };
}

void test('similar games hold at most a fifth of every prefix of Blended', () => {
  const popular = items('p', 22, 0.5);
  const recent = items('r', 68, 0.4);
  // Production shape: similar outscores everything and fills the combined ranking.
  const { blended } = build({ items: items('s', 143, 2), popular, recent, laneLimit: 50 });

  assert.equal(blended.length, 50);
  assert.equal(new Set(blended).size, 50);
  for (let length = 1; length <= blended.length; length += 1) {
    const similar = blended.slice(0, length).filter((id) => id.startsWith('s')).length;
    assert.ok(
      similar <= Math.ceil(length / 5),
      `${String(similar)} similar in the first ${String(length)}`
    );
  }
  assert.equal(blended.filter((id) => id.startsWith('s')).length, 10);
  assert.deepEqual(blended.slice(0, 7), ['s1', 'p1', 'p2', 'p3', 'p4', 's2', 'p5']);
});

void test('Blended keeps rank order and uses the share only as a ceiling', () => {
  const [p1, p2, p3] = items('p', 3, 2);
  const [s1] = items('s', 1, 1);
  assert.deepEqual(build({ items: [p1, p2, p3, s1], laneLimit: 4 }).blended, [
    'p1',
    'p2',
    'p3',
    's1',
  ]);
});

void test('similar games may exceed their share only when nothing else is left', () => {
  const popular = items('p', 2, 0.5);
  assert.deepEqual(
    build({ items: [...items('s', 4, 2), ...popular], popular, laneLimit: 5 }).blended,
    ['s1', 'p1', 'p2', 's2', 's3']
  );
});

void test('Popular and Recent survive a full combined ranking and never borrow similar games', () => {
  const { popular, recent } = build({
    items: items('s', 200, 2),
    popular: items('p', 3, 0.5),
    recent: items('r', 2, 0.9),
    laneLimit: 10,
  });

  assert.deepEqual(popular, ['p1', 'p2', 'p3', 'r1', 'r2']);
  assert.deepEqual(recent, ['r1', 'r2', 'p1', 'p2', 'p3']);
});

void test('a series takes at most two places in any lane', () => {
  const popular = items('p', 5, 1);
  const series = {
    p1: ['yu-gi-oh!'],
    p2: ['power of chaos', 'yu-gi-oh!'],
    p3: ['power of chaos', 'yu-gi-oh!'],
  };
  const result = build({ items: popular, popular, laneLimit: 4, series });

  // p3 only comes in last, to fill a lane with nothing else to show.
  assert.deepEqual(result.popular, ['p1', 'p2', 'p4', 'p5']);
  assert.deepEqual(result.blended, ['p1', 'p2', 'p4', 'p5']);
  assert.deepEqual(build({ items: popular, popular, laneLimit: 5, series }).popular, [
    'p1',
    'p2',
    'p4',
    'p5',
    'p3',
  ]);
});

void test('each game appears once per lane, whatever its platform', () => {
  const popular = items('p', 2, 1);
  const copies = popular.map((item) => ({ ...item, platformIgdbId: 48 }));
  assert.deepEqual(
    build({ items: [...popular, ...copies], popular: [...copies, ...popular], laneLimit: 10 })
      .popular,
    ['p1', 'p2']
  );
});
