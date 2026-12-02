/**
 * A game row's release date in Unix seconds, or NULL. Rows store it as IGDB's
 * first_release_date, the app's firstReleaseDate, or an ISO releaseDate.
 */
export function sqlFirstReleaseDatePayload(payloadRef = 'payload'): string {
  return `COALESCE(${sqlUnixPayload(payloadRef, 'first_release_date')}, ${sqlUnixPayload(payloadRef, 'firstReleaseDate')}, ${sqlIsoDatePayload(payloadRef, 'releaseDate')})`;
}

function sqlUnixPayload(payloadRef: string, field: string): string {
  return `CASE WHEN BTRIM(COALESCE(${payloadRef}->>'${field}', '')) ~ '^\\d+$' THEN (BTRIM(${payloadRef}->>'${field}'))::bigint ELSE NULL END`;
}

function sqlIsoDatePayload(payloadRef: string, field: string): string {
  return `CASE WHEN BTRIM(COALESCE(${payloadRef}->>'${field}', '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt ][0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?([Zz]|[+-][0-9]{2}:[0-9]{2})?)?$' AND pg_input_is_valid(BTRIM(${payloadRef}->>'${field}'), 'timestamptz') THEN EXTRACT(EPOCH FROM (BTRIM(${payloadRef}->>'${field}'))::timestamptz)::bigint ELSE NULL END`;
}
