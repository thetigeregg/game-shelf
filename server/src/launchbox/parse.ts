import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';

/** One `<Game>` from a LaunchBox `Data/Platforms/<Platform>.xml` file, with the fields we use. */
export interface LaunchboxXmlEntry {
  id: string;
  title: string;
  platformName: string;
  applicationPath: string;
  installationState: string | null;
  source: string | null;
  hidden: boolean;
  broken: boolean;
  launchboxDbId: number | null;
  playCount: number | null;
  playTimeSeconds: number | null;
  lastPlayedAt: string | null;
  alternateNames: string[];
}

type XmlRecord = Record<string, unknown>;

/** The numeric columns are Postgres INTEGER; a larger value would fail the whole scan. */
const MAX_INT4 = 2_147_483_647;

const parser = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => name === 'Game' || name === 'AlternateName',
});

export class LaunchboxXmlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LaunchboxXmlParseError';
  }
}

/**
 * Parses one LaunchBox platform XML file. Unknown elements are ignored, and games without an
 * `<ID>` are skipped. Throws `LaunchboxXmlParseError` when the XML is malformed.
 */
export function parseLaunchboxPlatformXml(xml: string): LaunchboxXmlEntry[] {
  // The parser itself accepts truncated or malformed XML, so validate first.
  try {
    SyntaxValidator.validate(xml);
  } catch (error) {
    // The package types a ValidationError class but doesn't export it at runtime.
    const line = (error as { line?: unknown }).line;
    const where = typeof line === 'number' ? ` at line ${String(line)}` : '';
    throw new LaunchboxXmlParseError(
      `Invalid XML${where}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const document = parser.parse(xml) as XmlRecord;
  if (!Object.hasOwn(document, 'LaunchBox')) {
    throw new LaunchboxXmlParseError('Missing <LaunchBox> root element');
  }
  // An empty <LaunchBox></LaunchBox> parses to a string, not an object.
  const root = asRecord(document['LaunchBox']) ?? {};

  const alternateNamesByGameId = new Map<string, string[]>();
  for (const alternate of asRecordArray(root['AlternateName'])) {
    // LaunchBox writes <GameID>; accept <GameId> too in case that ever changes.
    const gameId = readText(alternate, 'GameID') || readText(alternate, 'GameId');
    const name = readText(alternate, 'Name');
    if (!gameId || !name) {
      continue;
    }
    const names = alternateNamesByGameId.get(gameId) ?? [];
    names.push(name);
    alternateNamesByGameId.set(gameId, names);
  }

  const entries: LaunchboxXmlEntry[] = [];
  for (const game of asRecordArray(root['Game'])) {
    const id = readText(game, 'ID');
    if (!id) {
      continue;
    }

    entries.push({
      id,
      title: readText(game, 'Title'),
      platformName: readText(game, 'Platform'),
      applicationPath: readText(game, 'ApplicationPath'),
      installationState: readText(game, 'InstallationState') || null,
      source: readText(game, 'Source') || null,
      hidden: readBoolean(game, 'Hide'),
      broken: readBoolean(game, 'Broken'),
      launchboxDbId: readPositiveInteger(game, 'DatabaseID'),
      playCount: readNonNegativeInteger(game, 'PlayCount'),
      playTimeSeconds: readNonNegativeInteger(game, 'PlayTime'),
      lastPlayedAt: readIsoDate(game, 'LastPlayedDate'),
      alternateNames: alternateNamesByGameId.get(id) ?? [],
    });
  }

  return entries;
}

function asRecord(value: unknown): XmlRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as XmlRecord)
    : null;
}

function asRecordArray(value: unknown): XmlRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map(asRecord).filter((item): item is XmlRecord => item !== null);
}

function readText(record: XmlRecord, key: string): string {
  const value = record[key];
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

function readBoolean(record: XmlRecord, key: string): boolean {
  return readText(record, key).toLowerCase() === 'true';
}

function readPositiveInteger(record: XmlRecord, key: string): number | null {
  const value = readNonNegativeInteger(record, key);
  return value !== null && value > 0 ? value : null;
}

function readNonNegativeInteger(record: XmlRecord, key: string): number | null {
  const raw = readText(record, key);
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed <= MAX_INT4 ? parsed : null;
}

function readIsoDate(record: XmlRecord, key: string): string | null {
  const raw = readText(record, key);
  if (!raw) {
    return null;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
