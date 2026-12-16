import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from './config.js';

void test('readConfig trims the URL, drops trailing slashes and defaults the timeout', () => {
  const config = readConfig({
    GAME_SHELF_API_URL: ' https://example.test/api/ ',
    GAME_SHELF_CLIENT_TOKEN: ' token ',
  });
  assert.deepEqual(config, {
    apiBaseUrl: 'https://example.test/api',
    clientToken: 'token',
    requestTimeoutMs: 30_000,
  });
});

void test('readConfig reads a positive timeout and ignores an invalid one', () => {
  const base = { GAME_SHELF_API_URL: 'http://localhost:3000', GAME_SHELF_CLIENT_TOKEN: 't' };
  assert.equal(
    readConfig({ ...base, GAME_SHELF_REQUEST_TIMEOUT_MS: '5000' }).requestTimeoutMs,
    5000
  );
  assert.equal(
    readConfig({ ...base, GAME_SHELF_REQUEST_TIMEOUT_MS: '-1' }).requestTimeoutMs,
    30_000
  );
});

void test('readConfig rejects a missing or invalid URL and a missing token', () => {
  assert.throws(
    () => readConfig({ GAME_SHELF_CLIENT_TOKEN: 't' }),
    /GAME_SHELF_API_URL is required/
  );
  assert.throws(
    () => readConfig({ GAME_SHELF_API_URL: 'not a url', GAME_SHELF_CLIENT_TOKEN: 't' }),
    /absolute http\(s\) URL/
  );
  assert.throws(
    () => readConfig({ GAME_SHELF_API_URL: 'ftp://example.test', GAME_SHELF_CLIENT_TOKEN: 't' }),
    /absolute http\(s\) URL/
  );
  assert.throws(
    () => readConfig({ GAME_SHELF_API_URL: 'https://example.test' }),
    /GAME_SHELF_CLIENT_TOKEN is required/
  );
});
