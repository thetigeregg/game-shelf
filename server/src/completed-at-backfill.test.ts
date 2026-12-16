import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractCompletionArchive,
  nextCompletedAt,
  planCompletedAtBackfill,
  toIsoTimestamp,
  unescapeCopyValue,
  type CompletionArchive,
} from './completed-at-backfill.js';

function linesOf(text: string): string[] {
  return text.split('\n');
}

function copyRow(
  eventId: number,
  key: string,
  operation: string,
  payload: Record<string, unknown> | null,
  at: string,
  entityType = 'game'
): string {
  // pg_dump escapes backslashes in text columns.
  const payloadText = payload === null ? '\\N' : JSON.stringify(payload).replace(/\\/g, '\\\\');
  return [String(eventId), entityType, key, operation, payloadText, at].join('\t');
}

void test('unescapeCopyValue decodes COPY text escapes', () => {
  assert.equal(unescapeCopyValue('\\N'), null);
  assert.equal(unescapeCopyValue('a\\tb\\nc\\\\d'), 'a\tb\nc\\d');
  assert.equal(unescapeCopyValue('\\101\\x42\\b\\f\\r\\v\\q'), 'AB\b\f\r\vq');
});

void test('toIsoTimestamp reads Postgres timestamps', () => {
  assert.equal(toIsoTimestamp('2026-03-01 10:00:00.5+00'), '2026-03-01T10:00:00.500Z');
  assert.equal(toIsoTimestamp('2026-03-01 12:00:00+02'), '2026-03-01T10:00:00.000Z');
  assert.equal(toIsoTimestamp('nope'), null);
});

void test('nextCompletedAt follows the app rule', () => {
  assert.equal(nextCompletedAt('playing', null, 'completed', 't1'), 't1');
  assert.equal(nextCompletedAt('completed', 't1', 'completed', 't2'), 't1');
  assert.equal(nextCompletedAt('completed', 't1', 'replay', 't2'), 't1');
  assert.equal(nextCompletedAt('replay', 't1', 'completed', 't3'), 't3');
  assert.equal(nextCompletedAt('completed', 't1', 'dropped', 't2'), null);
});

void test('extractCompletionArchive replays game status histories from the dump', async () => {
  const dump = [
    'SET statement_timeout = 0;',
    'COPY public.games (igdb_game_id, payload) FROM stdin;',
    '1\t{"status":"completed"}',
    '\\.',
    'COPY public.sync_events (event_id, entity_type, entity_key, operation, payload, server_timestamp) FROM stdin;',
    // Completed in the log, then a rating change: the completion date holds.
    copyRow(
      1,
      '1::6',
      'upsert',
      { status: 'playing', title: 'Back\\slash' },
      '2025-01-01 00:00:00+00'
    ),
    copyRow(3, '1::6', 'upsert', { status: 'completed' }, '2025-02-01 00:00:00+00'),
    copyRow(4, '1::6', 'upsert', { status: 'completed', rating: 4 }, '2025-03-01 00:00:00+00'),
    // Rows come in physical order; event ids decide.
    copyRow(2, '1::6', 'upsert', { status: 'wantToPlay' }, '2025-01-15 00:00:00+00'),
    // Completed when first seen: no proven date.
    copyRow(5, '2::6', 'upsert', { status: 'completed' }, '2025-01-01 00:00:00+00'),
    // Deleted, then re-added completed: starts over without a date.
    copyRow(6, '3::6', 'upsert', { status: 'playing' }, '2025-01-01 00:00:00+00'),
    copyRow(7, '3::6', 'upsert', { status: 'completed' }, '2025-01-02 00:00:00+00'),
    copyRow(8, '3::6', 'delete', null, '2025-01-03 00:00:00+00'),
    copyRow(9, '3::6', 'upsert', { status: 'completed' }, '2025-01-04 00:00:00+00'),
    // Written in steps (game, then status) a second apart: an import or rematch, not a completion.
    copyRow(16, '9::6', 'upsert', { status: null }, '2025-06-10 00:00:00+00'),
    copyRow(17, '9::6', 'upsert', { status: 'completed' }, '2025-06-10 00:00:01+00'),
    // Deleted for good, other entities, malformed rows.
    copyRow(10, '4::6', 'upsert', { status: 'playing' }, '2025-01-01 00:00:00+00'),
    copyRow(11, '4::6', 'delete', null, '2025-01-02 00:00:00+00'),
    copyRow(12, 'tag-1', 'upsert', { name: 'x' }, '2025-01-01 00:00:00+00', 'tag'),
    copyRow(13, '5::6', 'upsert', null, '2025-01-01 00:00:00+00'),
    '14\tgame\t6::6\tupsert\tnot json\t2025-01-01 00:00:00+00',
    'x\tgame\t7::6\tupsert\t{}\t2025-01-01 00:00:00+00',
    '15\tgame\t8::6\tupsert\t{}\tbad time',
    '\\.',
    'COPY public.sync_events (event_id, entity_type) FROM stdin;',
    '\\.',
  ].join('\n');

  const archive = await extractCompletionArchive(linesOf(dump));

  assert.equal(archive.maxEventId, 17);
  assert.deepEqual(archive.games, {
    '1::6': { status: 'completed', completedAt: '2025-02-01T00:00:00.000Z' },
    '2::6': { status: 'completed', completedAt: null },
    '3::6': { status: 'completed', completedAt: null },
    '5::6': { status: null, completedAt: null },
    '6::6': { status: null, completedAt: null },
    '9::6': { status: 'completed', completedAt: null },
  });
});

void test('planCompletedAtBackfill dates only games the archive proves', () => {
  const archive: CompletionArchive = {
    maxEventId: 10,
    games: {
      '1::6': { status: 'completed', completedAt: '2025-02-01T00:00:00.000Z' },
      '2::6': { status: 'completed', completedAt: '2025-02-02T00:00:00.000Z' },
      '3::6': { status: 'playing', completedAt: null },
      '4::6': { status: 'completed', completedAt: null },
      '5::6': { status: 'completed', completedAt: '2025-02-05T00:00:00.000Z' },
      '7::6': { status: 'replay', completedAt: '2025-02-07T00:00:00.000Z' },
    },
  };
  const game = (id: string, payload: Record<string, unknown>) => ({
    igdbGameId: id,
    platformIgdbId: 6,
    payload: { title: `Game ${id}`, ...payload },
  });

  const plan = planCompletedAtBackfill(archive, [
    game('1', { status: 'completed' }),
    game('2', { status: 'replay', customTitle: 'Custom' }),
    game('3', { status: 'completed' }),
    game('4', { status: 'completed', completedAt: null }),
    game('5', { status: 'completed', completedAt: '2026-01-01T00:00:00.000Z' }),
    game('6', { status: 'completed' }),
    game('7', { status: 'completed' }),
    game('8', { status: 'playing' }),
    { igdbGameId: '9', platformIgdbId: 6, payload: { status: 'replay', title: '' } },
  ]);

  assert.deepEqual(plan.updates, [
    {
      igdbGameId: '1',
      platformIgdbId: 6,
      title: 'Game 1',
      completedAt: '2025-02-01T00:00:00.000Z',
    },
    {
      igdbGameId: '2',
      platformIgdbId: 6,
      title: 'Custom',
      completedAt: '2025-02-02T00:00:00.000Z',
    },
  ]);
  assert.deepEqual(plan.skipped, {
    alreadyDated: [{ title: 'Game 5', status: 'completed' }],
    notInArchive: [
      { title: 'Game 6', status: 'completed' },
      { title: '9', status: 'replay' },
    ],
    statusChangedSinceArchive: [
      { title: 'Game 3', status: 'completed' },
      { title: 'Game 7', status: 'completed' },
    ],
    completedBeforeLog: [{ title: 'Game 4', status: 'completed' }],
  });
});
